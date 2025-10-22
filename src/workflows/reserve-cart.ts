import {
  CartWorkflowDTO,
  LinkDefinition,
  PromotionDTO,
  UsageComputedActions,
} from "@medusajs/framework/types";
import { Modules, OrderWorkflowEvents } from "@medusajs/framework/utils";
import {
  createWorkflow,
  parallelize,
  transform,
  when,
  WorkflowData,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";

import {
  acquireLockStep,
  createOrdersStep,
  updateCartsStep,
  reserveInventoryStep,
  releaseLockStep,
  useQueryGraphStep,
  createRemoteLinkStep,
  emitEventStep,
} from "@medusajs/medusa/core-flows";
import {
  THIRTY_SECONDS,
  THREE_DAYS,
  TWO_MINUTES,
  completeCartFields,
} from "./constants";
import {
  prepareLineItemData,
  PrepareLineItemDataInput,
} from "./prepare-line-item-data";
import { prepareConfirmInventoryInput } from "./prepare-confirm-inventory-input";
import { registerUsageStep } from ".//register-promotion-usage";
import { prepareDepositFeeItemsStep } from ".//prepare-deposit-fee-items";

/**
 * Input data required to reserve a cart.
 */
export type ReserveCartWorkflowInput = {
  /**
   * The ID of the cart to reserve.
   */
  id: string;
};

/**
 * Output data returned after reserving a cart.
 */
export type ReserveCartWorkflowOutput = {
  /**
   * The ID of the reserved order that was created.
   */
  id: string;
};

export const reserveCartWorkflowId = "reserve-cart";

/**
 * This workflow reserves a cart by converting it into a draft order with RESERVED status.
 * Unlike the complete cart workflow, this does not process payments or require shipping addresses.
 *
 * The workflow performs the following operations:
 * 1. Acquires a lock on the cart to prevent concurrent modifications
 * 2. Checks if an order already exists for this cart
 * 3. If no order exists:
 *    - Converts cart items to order line items
 *    - Creates a draft order with RESERVED status
 *    - Reserves inventory for the order items
 *    - Registers promotion usage
 *    - Links the order to the cart and promotions
 *    - Marks the cart as completed
 *    - Emits order.placed event
 * 4. Releases the cart lock
 * 5. Returns the order ID
 *
 * Key differences from complete-cart workflow:
 * - No payment processing or authorization
 * - No shipping/billing address requirements
 * - Order status is RESERVED instead of PENDING
 * - Order is marked as draft (is_draft_order: true)
 * - No hooks for custom validation or actions
 *
 * @example
 * const { result } = await reserveCartWorkflow(container).run({
 *   input: {
 *     id: "cart_123"
 *   }
 * })
 *
 * console.log(result.id) // order_456
 *
 * @summary
 * Reserve a cart by creating a draft order without payment processing.
 */
export const reserveCartWorkflow = createWorkflow(
  {
    name: reserveCartWorkflowId,
    store: true,
    idempotent: false,
    retentionTime: THREE_DAYS,
  },
  (input: WorkflowData<ReserveCartWorkflowInput>) => {
    acquireLockStep({
      key: input.id,
      timeout: THIRTY_SECONDS,
      ttl: TWO_MINUTES,
    });

    const [orderCarts, cartDatas] = parallelize(
      useQueryGraphStep({
        entity: "order_cart",
        fields: ["cart_id", "order_id"],
        filters: { cart_id: input.id },
      }),
      useQueryGraphStep({
        entity: "cart",
        fields: completeCartFields,
        filters: { id: input.id },
      }).config({
        name: "cart-query",
      }),
    );

    const { orderCart, cartData } = transform(
      { orderCarts, cartDatas },
      ({ orderCarts, cartDatas }) => {
        return {
          orderCart: orderCarts?.data?.[0] as any,
          cartData: cartDatas?.data?.[0] as any,
        };
      },
    );

    const orderId = transform({ orderCart }, ({ orderCart }) => {
      return orderCart?.order_id;
    });

    const order = when("create-order", { orderId }, ({ orderId }) => {
      return !orderId;
    }).then(() => {
      const { variants, sales_channel_id } = transform(
        { cart: cartData },
        (data) => {
          const variantsMap: Record<string, any> = {};
          const allItems = data.cart?.items?.map((item) => {
            variantsMap[item.variant_id] = item.variant;

            return {
              id: item.id,
              variant_id: item.variant_id,
              quantity: item.quantity,
            };
          });

          return {
            variants: Object.values(variantsMap),
            items: allItems,
            sales_channel_id: data.cart.sales_channel_id,
          };
        },
      );

      const preparedItems = transform({ cart: cartData }, ({ cart }) => {
        return (cart.items ?? []).map((item) => ({
          id: item.id,
          variant_id: item.variant_id,
          title: item.title,
          quantity: item.quantity,
        }));
      });

      const depositFeeItems = prepareDepositFeeItemsStep({
        items: preparedItems,
      });

      const cartToOrder = transform(
        { cart: cartData, depositFeeItems },
        ({ cart, depositFeeItems }) => {
          const allItems = (cart.items ?? []).map((item) => {
            const input: PrepareLineItemDataInput = {
              item,
              variant: item.variant,
              cartId: cart.id,
              unitPrice: item.unit_price,
              isTaxInclusive: item.is_tax_inclusive,
              taxLines: item.tax_lines ?? [],
              adjustments: item.adjustments ?? [],
            };

            return prepareLineItemData(input);
          });

          const allItemsWithDeposits = [...allItems, ...depositFeeItems];

          const itemAdjustments = allItems
            .map((item) => item.adjustments ?? [])
            .flat(1);

          const promoCodes = itemAdjustments
            .map((adjustment) => adjustment.code)
            .filter(Boolean);

          return {
            region_id: cart.region?.id,
            customer_id: cart.customer?.id,
            sales_channel_id: cart.sales_channel_id,
            status: "pending",
            // status: PosOrderStatus.RESERVED,
            is_draft_order: false,
            email: cart.email,
            currency_code: cart.currency_code,
            no_notification: false,
            items: allItemsWithDeposits,
            metadata: cart.metadata,
            promo_codes: promoCodes,
          };
        },
      );

      const createdOrders = createOrdersStep([cartToOrder]);

      const createdOrder = transform({ createdOrders }, ({ createdOrders }) => {
        return createdOrders[0];
      });

      const reservationItemsData = transform(
        { createdOrder },
        ({ createdOrder }) =>
          createdOrder.items!.map((i) => ({
            variant_id: i.variant_id,
            quantity: i.quantity,
            id: i.id,
          })),
      );

      const formatedInventoryItems = transform(
        {
          input: {
            sales_channel_id,
            variants,
            items: reservationItemsData,
          },
        },
        prepareConfirmInventoryInput,
      );

      const updateCompletedAt = transform({ cart: cartData }, ({ cart }) => {
        return {
          id: cart.id,
          completed_at: new Date(),
        };
      });

      const promotionUsage = transform(
        { cart: cartData },
        ({ cart }: { cart: CartWorkflowDTO }) => {
          const promotionUsage: UsageComputedActions[] = [];

          const itemAdjustments = (cart.items ?? [])
            .map((item) => item.adjustments ?? [])
            .flat(1);

          for (const adjustment of itemAdjustments) {
            promotionUsage.push({
              amount: adjustment.amount,
              code: adjustment.code!,
            });
          }

          return {
            computedActions: promotionUsage,
            registrationContext: {
              customer_id: cart.customer?.id || null,
              customer_email: cart.email || null,
            },
          };
        },
      );

      const linksToCreate = transform(
        { cart: cartData, createdOrder },
        ({ cart, createdOrder }) => {
          const links: LinkDefinition[] = [
            {
              [Modules.ORDER]: { order_id: createdOrder.id },
              [Modules.CART]: { cart_id: cart.id },
            },
          ];

          if (cart.promotions?.length) {
            cart.promotions.forEach((promotion: PromotionDTO) => {
              links.push({
                [Modules.ORDER]: { order_id: createdOrder.id },
                [Modules.PROMOTION]: { promotion_id: promotion.id },
              });
            });
          }

          return links;
        },
      );

      parallelize(
        createRemoteLinkStep(linksToCreate),
        updateCartsStep([updateCompletedAt]),
        reserveInventoryStep(formatedInventoryItems),
        registerUsageStep(promotionUsage),
        emitEventStep({
          eventName: OrderWorkflowEvents.PLACED,
          data: { id: createdOrder.id },
        }),
      );

      return createdOrder;
    });

    releaseLockStep({
      key: input.id,
    });

    const result = transform({ order, orderId }, ({ order, orderId }) => {
      return { id: order?.id ?? orderId } as ReserveCartWorkflowOutput;
    });

    return new WorkflowResponse(result);
  },
);
