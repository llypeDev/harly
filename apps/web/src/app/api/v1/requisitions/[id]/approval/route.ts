import {
  requisitionActorForKey,
  requisitionApiError,
  requisitionPayload,
} from "@/features/requisitions/api";
import { submitRequisition, withdrawRequisitionApproval } from "@/features/requisitions/service";
import { buildRouteHandler } from "@/server/api/contracts";
import {
  requestRequisitionApprovalContract,
  withdrawRequisitionApprovalContract,
} from "@/server/api/contracts/requisitions";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const POST = withApi(
  buildRouteHandler(requestRequisitionApprovalContract, async ({ params, body, auth }) => {
    const actor = await requisitionActorForKey(auth);
    const { approverId } = body as { approverId: string };
    const result = await submitRequisition(actor, params.id, approverId);
    if (!result.ok) throw requisitionApiError(result.code);
    return apiOk(await requisitionPayload(actor, params.id));
  }),
);

export const DELETE = withApi(
  buildRouteHandler(withdrawRequisitionApprovalContract, async ({ params, auth }) => {
    const actor = await requisitionActorForKey(auth);
    const result = await withdrawRequisitionApproval(actor, params.id);
    if (!result.ok) throw requisitionApiError(result.code);
    return apiOk(await requisitionPayload(actor, params.id));
  }),
);
