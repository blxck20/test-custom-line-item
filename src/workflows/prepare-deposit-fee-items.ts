import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";

export type PrepareDepositFeeItemsInput = {
  items: {
    id: string;
    variant_id: string;
    title: string;
    quantity: number;
  }[];
};

export const prepareDepositFeeItemsStep = createStep(
  "prepare-deposit-fee-items",
  async (input: PrepareDepositFeeItemsInput, { container }) => {
    const query = container.resolve(ContainerRegistrationKeys.QUERY);
    const depositFeeItemsToAdd: any[] = [];

    for (const lineItem of input.items) {
      if (!lineItem || !lineItem.variant_id) {
        continue;
      }

      const {
        data: [variant],
      } = await query.graph({
        entity: "product_variant",
        fields: [
          "id",
          "inventory_items.inventory_item_id",
          "inventory_items.inventory.metadata",
        ],
        filters: {
          id: lineItem.variant_id,
        },
      });

      if (!variant || !variant.inventory_items) {
        continue;
      }

      const inventoryItems = variant.inventory_items;

      if (!inventoryItems || inventoryItems.length === 0) {
        continue;
      }

      for (const inventoryItem of inventoryItems) {
        const depositFee = (inventoryItem?.inventory?.metadata?.deposit_fee ||
          0) as any;

        if (depositFee == null || depositFee <= 0) {
          continue;
        }

        depositFeeItemsToAdd.push({
          title: `Deposit Fee - ${lineItem.title}`,
          unit_price: depositFee,
          quantity: lineItem.quantity,
          is_discountable: false,
          is_tax_inclusive: false,
          is_custom_price: true,
          requires_shipping: false,
          metadata: {
            is_deposit_fee: true,
            product_line_item_id: lineItem.id,
            inventory_item_id: inventoryItem!.inventory_item_id,
          },
        });
      }
    }

    return new StepResponse(depositFeeItemsToAdd);
  },
);
