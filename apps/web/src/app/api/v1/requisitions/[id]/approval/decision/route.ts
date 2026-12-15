import {
  requisitionActorForKey,
  requisitionApiError,
  requisitionPayload,
} from "@/features/requisitions/api";
import { decideRequisition } from "@/features/requisitions/service";
import { buildRouteHandler } from "@/server/api/contracts";
import { decideRequisitionApprovalContract } from "@/server/api/contracts/requisitions";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const POST = withApi(
  buildRouteHandler(decideRequisitionApprovalContract, async ({ params, body, auth }) => {
    const actor = await requisitionActorForKey(auth);
    const decision = body as { decision: "approve" | "reject"; comment?: string };
    const result = await decideRequisition(
      actor,
      params.id,
      decision.decision === "approve" ? "approved" : "rejected",
      decision.comment,
    );
    if (!result.ok) throw requisitionApiError(result.code);
    return apiOk(await requisitionPayload(actor, params.id));
  }),
);
