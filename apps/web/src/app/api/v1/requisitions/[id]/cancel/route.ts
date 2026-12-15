import {
  requisitionActorForKey,
  requisitionApiError,
  requisitionPayload,
} from "@/features/requisitions/api";
import { cancelRequisition } from "@/features/requisitions/service";
import { buildRouteHandler } from "@/server/api/contracts";
import { cancelRequisitionContract } from "@/server/api/contracts/requisitions";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const POST = withApi(
  buildRouteHandler(cancelRequisitionContract, async ({ params, auth }) => {
    const actor = await requisitionActorForKey(auth);
    const result = await cancelRequisition(actor, params.id);
    if (!result.ok) throw requisitionApiError(result.code);
    return apiOk(await requisitionPayload(actor, params.id));
  }),
);
