import { prepareRetrieveQuery } from "@medusajs/framework";
import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { HttpTypes } from "@medusajs/framework/types";
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
} from "@medusajs/framework/utils";
import { refetchCart } from "@medusajs/medusa/api/store/carts/helpers";
import { defaultStoreCartFields } from "@medusajs/medusa/api/store/carts/query-config";
import { reserveCartWorkflowId } from "../../../../../workflows/reserve-cart";

export const POST = async (
  req: MedusaRequest,
  res: MedusaResponse<HttpTypes.StoreCompleteCartResponse>,
) => {
  const cart_id = req.params.id;
  const we = req.scope.resolve(Modules.WORKFLOW_ENGINE);

  const { errors, result, transaction } = await we.run(reserveCartWorkflowId, {
    input: { id: cart_id },
    transactionId: cart_id,
    throwOnError: false,
  });

  console.log("Workflow result:", result);

  console.log("Workflow errors:", errors);

  if (!transaction.hasFinished()) {
    throw new MedusaError(
      MedusaError.Types.CONFLICT,
      "Cart is already being reserved by another request",
    );
  }

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY);

  if (errors?.[0]) {
    const error = errors[0].error;

    const cart = await refetchCart(
      cart_id,
      req.scope,
      prepareRetrieveQuery(
        {},
        {
          defaults: defaultStoreCartFields,
        },
      ).remoteQueryConfig.fields,
    );

    res.status(400).json({
      type: "cart",
      cart,
      error: {
        message: error.message,
        name: error.name,
        type: error.type,
      },
    });
    return;
  }

  const {
    data: [order],
  } = await query.graph({
    entity: "order",
    fields: req.queryConfig.fields,
    filters: { id: result.id },
  });

  res.status(200).json({
    type: "order",
    order: order as any,
  });
};
