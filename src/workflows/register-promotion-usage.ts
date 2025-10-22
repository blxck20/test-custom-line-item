import {
  IPromotionModuleService,
  UsageComputedActions,
} from "@medusajs/framework/types";
import { Modules } from "@medusajs/framework/utils";
import { StepResponse, createStep } from "@medusajs/framework/workflows-sdk";

export const registerUsageStepId = "register-usage";

export type CampaignBudgetUsageContext = {
  /**
   * The ID of the customer.
   */
  customer_id: string | null;
  /**
   * The email of the customer.
   */
  customer_email: string | null;
};

type RegisterUsageStepInput = {
  computedActions: UsageComputedActions[];
  registrationContext: CampaignBudgetUsageContext;
};
/**
 * This step registers usage for a promotion.
 */
export const registerUsageStep = createStep(
  registerUsageStepId,
  async (data: RegisterUsageStepInput, { container }) => {
    if (!data.computedActions.length) {
      return new StepResponse(null, {
        computedActions: [],
        registrationContext: data.registrationContext,
      });
    }

    const promotionModule = container.resolve<IPromotionModuleService>(
      Modules.PROMOTION,
    );

    await promotionModule.registerUsage(
      data.computedActions,
      // @ts-ignore
      data.registrationContext,
    );

    return new StepResponse(null, data);
  },
  async (revertData, { container }) => {
    if (!revertData?.computedActions.length) {
      return;
    }

    const promotionModule = container.resolve<IPromotionModuleService>(
      Modules.PROMOTION,
    );

    await promotionModule.revertUsage(
      revertData.computedActions,
      // @ts-ignore
      revertData.registrationContext,
    );
  },
);
