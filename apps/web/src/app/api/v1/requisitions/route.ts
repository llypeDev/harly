import { ApiError } from "@harly/api";

import {
  requisitionActorForKey,
  requisitionApiError,
  requisitionPayload,
} from "@/features/requisitions/api";
import { createRequisition, listRequisitions } from "@/features/requisitions/service";
import { requisitionCreateSchema, type RequisitionStatus } from "@/features/requisitions/shared";
import { buildRouteHandler } from "@/server/api/contracts";
import {
  createRequisitionContract,
  listRequisitionsContract,
} from "@/server/api/contracts/requisitions";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

export const GET = withApi(
  buildRouteHandler(listRequisitionsContract, async ({ query, auth }) => {
    const q = query as { status?: RequisitionStatus; limit?: number; cursor?: string };
    const limit = q.limit ?? 50;
    const offset = q.cursor && /^\d+$/.test(q.cursor) ? Number(q.cursor) : 0;
    const actor = await requisitionActorForKey(auth);
    const result = await listRequisitions(actor, { status: q.status, limit: limit + 1, offset });
    if (!result.ok) throw requisitionApiError(result.code);
    const hasMore = result.items.length > limit;
    const items = result.items.slice(0, limit);
    return apiOk(
      items.map((item) => ({
        id: item.id,
        reference: item.reference,
        title: item.title,
        department: item.department,
        location: item.location,
        openings: item.openings,
        status: item.status,
        requestedById: item.requestedBy.id,
        hiringManagerId: item.hiringManager?.id ?? null,
        approverId: item.approver?.id ?? null,
        createdAt: item.createdAt.toISOString(),
        updatedAt: item.updatedAt.toISOString(),
      })),
      { pagination: { nextCursor: hasMore ? String(offset + limit) : null, hasMore, limit } },
    );
  }),
);

export const POST = withApi(
  buildRouteHandler(createRequisitionContract, async ({ body, auth }) => {
    const parsed = requisitionCreateSchema.safeParse(body ?? {});
    if (!parsed.success) throw ApiError.unprocessable("Validation failed.", parsed.error.issues);
    const actor = await requisitionActorForKey(auth);
    const result = await createRequisition(actor, parsed.data);
    if (!result.ok) throw requisitionApiError(result.code);
    return apiOk(await requisitionPayload(actor, result.requisition.id), { status: 201 });
  }),
);
