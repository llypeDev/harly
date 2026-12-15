import { ApiError } from "@harly/api";

import {
  requisitionActorForKey,
  requisitionApiError,
  requisitionPayload,
} from "@/features/requisitions/api";
import { updateRequisition } from "@/features/requisitions/service";
import { requisitionUpdateSchema } from "@/features/requisitions/shared";
import { buildRouteHandler } from "@/server/api/contracts";
import {
  getRequisitionContract,
  updateRequisitionContract,
} from "@/server/api/contracts/requisitions";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(getRequisitionContract, async ({ params, auth }) => {
    const actor = await requisitionActorForKey(auth);
    return apiOk(await requisitionPayload(actor, params.id));
  }),
);

export const PATCH = withApi(
  buildRouteHandler(updateRequisitionContract, async ({ params, body, auth }) => {
    const parsed = requisitionUpdateSchema.safeParse(body ?? {});
    if (!parsed.success) throw ApiError.unprocessable("Validation failed.", parsed.error.issues);
    const actor = await requisitionActorForKey(auth);
    const result = await updateRequisition(actor, params.id, parsed.data);
    if (!result.ok) throw requisitionApiError(result.code);
    return apiOk(await requisitionPayload(actor, params.id));
  }),
);
