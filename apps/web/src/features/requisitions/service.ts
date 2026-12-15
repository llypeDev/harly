import "server-only";

import { and, asc, count, desc, eq, inArray, isNull, max, or, sql, type AnyColumn, type SQL } from "drizzle-orm";

import {
  db,
  jobRequisitionApprovals,
  jobRequisitions,
  jobs,
  member,
  user,
  workspaceSettings,
  type JobRequisition,
  type JobRequisitionApproval,
} from "@harly/db";

import { getWorkspaceContext } from "@/features/workspaces/context";
import { getMemberPolicy, getRolePolicy } from "@/features/workspaces/member-permissions";
import type { Permission, RoleScope } from "@/features/workspaces/permissions";
import { logAuditEvent } from "@/lib/audit-log";
import { createNotification } from "@/server/notify/inbox";
import { emitWebhookEvent } from "@/server/webhooks/emit";
import { createLogger } from "@/lib/logger";

import {
  canCancelRequisition,
  canCreateJobFromRequisition,
  canEditRequisition,
  canManageRequisition,
  canSubmitRequisition,
  isEligibleRequisitionApprover,
  requisitionReference,
  requisitionVisibleUnderScope,
  type RequisitionCreateInput,
  type RequisitionFailureCode,
  type RequisitionResult,
  type RequisitionStatus,
  type RequisitionUpdateInput,
} from "./shared";

const log = createLogger("requisitions");

/**
 * Job requisitions. Every function takes an explicit actor (who acts, with the
 * permissions and role scope they hold right now), so the dashboard, the REST
 * API and MCP share one implementation. Results are `{ ok, code }`, never
 * thrown messages, so each surface can show its own translated text.
 */

export type RequisitionActor = {
  workspaceId: string;
  userId: string;
  email: string | null;
  role: string;
  permissions: readonly Permission[];
  scope: RoleScope;
};

/** The signed-in member, for dashboard actions and MCP tools. */
export async function sessionRequisitionActor(): Promise<RequisitionActor> {
  const ctx = await getWorkspaceContext();
  const policy = await getRolePolicy(ctx.organization.id, ctx.roleKey);
  return {
    workspaceId: ctx.organization.id,
    userId: ctx.user.id,
    email: ctx.user.email,
    role: ctx.roleKey,
    permissions: policy.permissions,
    scope: policy.scope,
  };
}

/** An active member read from the database alone (REST keys act as their creator). */
export async function memberRequisitionActor(
  workspaceId: string,
  userId: string,
): Promise<RequisitionActor | null> {
  const policy = await getMemberPolicy(workspaceId, userId);
  if (!policy) return null;
  const [row] = await db.select({ email: user.email }).from(user).where(eq(user.id, userId)).limit(1);
  return {
    workspaceId,
    userId,
    email: row?.email ?? null,
    role: policy.role,
    permissions: policy.permissions,
    scope: policy.scope,
  };
}

const has = (actor: RequisitionActor, permission: Permission) => actor.permissions.includes(permission);

function fail(code: RequisitionFailureCode): { ok: false; code: RequisitionFailureCode } {
  return { ok: false, code };
}

function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    if ((current as { code?: string }).code === "23505") return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

function lowerIn(column: AnyColumn, values: readonly string[]): SQL {
  return sql`lower(${column}) in (${sql.join(
    values.map((value) => sql`${value.toLowerCase()}`),
    sql`, `,
  )})`;
}

/** SQL twin of requisitionVisibleUnderScope; undefined when unrestricted. */
function requisitionScopeSql(actor: RequisitionActor): SQL | undefined {
  const { scope } = actor;
  if (scope.jobAccess === "all" && scope.departments.length === 0 && scope.regions.length === 0) {
    return undefined;
  }
  const involved = or(
    eq(jobRequisitions.requestedById, actor.userId),
    eq(jobRequisitions.hiringManagerId, actor.userId),
    sql`exists (select 1 from ${jobRequisitionApprovals} where ${jobRequisitionApprovals.requisitionId} = ${jobRequisitions.id} and ${jobRequisitionApprovals.approverId} = ${actor.userId})`,
  )!;
  if (scope.jobAccess !== "all") return involved;
  const clauses: SQL[] = [];
  if (scope.departments.length > 0) clauses.push(lowerIn(jobRequisitions.department, scope.departments));
  if (scope.regions.length > 0) clauses.push(lowerIn(jobRequisitions.region, scope.regions));
  return or(involved, and(...clauses))!;
}

async function loadRequisition(actor: RequisitionActor, id: string): Promise<JobRequisition | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [row] = await db
    .select()
    .from(jobRequisitions)
    .where(
      and(
        eq(jobRequisitions.id, id),
        eq(jobRequisitions.workspaceId, actor.workspaceId),
        requisitionScopeSql(actor),
      ),
    )
    .limit(1);
  return row ?? null;
}

async function pendingRound(requisitionId: string): Promise<JobRequisitionApproval | null> {
  const [round] = await db
    .select()
    .from(jobRequisitionApprovals)
    .where(
      and(
        eq(jobRequisitionApprovals.requisitionId, requisitionId),
        eq(jobRequisitionApprovals.status, "pending"),
      ),
    )
    .limit(1);
  return round ?? null;
}

async function liveJobFor(workspaceId: string, requisitionId: string) {
  const [job] = await db
    .select({ id: jobs.id, title: jobs.title, status: jobs.status })
    .from(jobs)
    .where(
      and(
        eq(jobs.workspaceId, workspaceId),
        eq(jobs.requisitionId, requisitionId),
        isNull(jobs.deletedAt),
      ),
    )
    .limit(1);
  return job ?? null;
}

async function userNames(ids: Array<string | null | undefined>): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (unique.length === 0) return new Map();
  const rows = await db.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, unique));
  return new Map(rows.map((row) => [row.id, row.name]));
}

export type RequisitionListItem = {
  id: string;
  reference: string;
  title: string;
  department: string | null;
  location: string | null;
  openings: number;
  status: RequisitionStatus;
  requestedBy: { id: string; name: string };
  hiringManager: { id: string; name: string } | null;
  approver: { id: string; name: string } | null;
  createdAt: Date;
  updatedAt: Date;
};

export async function listRequisitions(
  actor: RequisitionActor,
  input: { status?: RequisitionStatus; limit?: number; offset?: number; awaitingMe?: boolean } = {},
): Promise<RequisitionResult<{ items: RequisitionListItem[]; total: number; counts: Record<RequisitionStatus, number> }>> {
  if (!has(actor, "requisitions:view")) return fail("notPermitted");
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
  const offset = Math.max(input.offset ?? 0, 0);
  const scope = requisitionScopeSql(actor);
  const awaitingMe = input.awaitingMe
    ? sql`exists (select 1 from ${jobRequisitionApprovals} where ${jobRequisitionApprovals.requisitionId} = ${jobRequisitions.id} and ${jobRequisitionApprovals.status} = 'pending' and ${jobRequisitionApprovals.approverId} = ${actor.userId})`
    : undefined;
  const base = and(eq(jobRequisitions.workspaceId, actor.workspaceId), scope, awaitingMe);
  const where = and(base, input.status ? eq(jobRequisitions.status, input.status) : undefined);

  const [rows, [total], grouped] = await Promise.all([
    db
      .select()
      .from(jobRequisitions)
      .where(where)
      .orderBy(desc(jobRequisitions.updatedAt), desc(jobRequisitions.number))
      .limit(limit)
      .offset(offset),
    db.select({ value: count() }).from(jobRequisitions).where(where),
    db
      .select({ status: jobRequisitions.status, value: count() })
      .from(jobRequisitions)
      .where(base)
      .groupBy(jobRequisitions.status),
  ]);
  const rounds = rows.length
    ? await db
        .select({ requisitionId: jobRequisitionApprovals.requisitionId, approverId: jobRequisitionApprovals.approverId })
        .from(jobRequisitionApprovals)
        .where(
          and(
            inArray(
              jobRequisitionApprovals.requisitionId,
              rows.map((row) => row.id),
            ),
            eq(jobRequisitionApprovals.status, "pending"),
          ),
        )
    : [];
  const approverByRequisition = new Map(rounds.map((round) => [round.requisitionId, round.approverId]));
  const names = await userNames([
    ...rows.flatMap((row) => [row.requestedById, row.hiringManagerId]),
    ...rounds.map((round) => round.approverId),
  ]);
  const counts = {
    draft: 0,
    pending_approval: 0,
    approved: 0,
    rejected: 0,
    cancelled: 0,
    filled: 0,
  } satisfies Record<RequisitionStatus, number>;
  for (const row of grouped) counts[row.status] = row.value;

  return {
    ok: true,
    total: total?.value ?? 0,
    counts,
    items: rows.map((row) => {
      const approverId = approverByRequisition.get(row.id);
      return {
        id: row.id,
        reference: requisitionReference(row.number),
        title: row.title,
        department: row.department,
        location: row.location,
        openings: row.openings,
        status: row.status,
        requestedBy: { id: row.requestedById, name: names.get(row.requestedById) ?? "" },
        hiringManager: row.hiringManagerId
          ? { id: row.hiringManagerId, name: names.get(row.hiringManagerId) ?? "" }
          : null,
        approver: approverId ? { id: approverId, name: names.get(approverId) ?? "" } : null,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      };
    }),
  };
}

export type RequisitionApprovalRound = {
  id: string;
  status: "pending" | "approved" | "rejected" | "cancelled";
  requester: { id: string; name: string };
  approver: { id: string; name: string };
  decidedBy: { id: string; name: string } | null;
  comment: string | null;
  requestedAt: Date;
  decidedAt: Date | null;
};

export type RequisitionDetail = {
  requisition: JobRequisition;
  reference: string;
  requestedBy: { id: string; name: string };
  hiringManager: { id: string; name: string } | null;
  rounds: RequisitionApprovalRound[];
  pending: RequisitionApprovalRound | null;
  job: { id: string; title: string; status: "draft" | "open" | "closed" } | null;
};

export async function getRequisition(
  actor: RequisitionActor,
  id: string,
): Promise<RequisitionResult<{ detail: RequisitionDetail }>> {
  if (!has(actor, "requisitions:view")) return fail("notPermitted");
  const requisition = await loadRequisition(actor, id);
  if (!requisition) return fail("requisitionNotFound");
  return { ok: true, detail: await buildDetail(requisition) };
}

async function buildDetail(requisition: JobRequisition): Promise<RequisitionDetail> {
  const [roundRows, job] = await Promise.all([
    db
      .select()
      .from(jobRequisitionApprovals)
      .where(eq(jobRequisitionApprovals.requisitionId, requisition.id))
      .orderBy(asc(jobRequisitionApprovals.createdAt)),
    liveJobFor(requisition.workspaceId, requisition.id),
  ]);
  const names = await userNames([
    requisition.requestedById,
    requisition.hiringManagerId,
    ...roundRows.flatMap((round) => [round.requesterId, round.approverId, round.decidedById]),
  ]);
  const person = (id: string) => ({ id, name: names.get(id) ?? "" });
  const rounds: RequisitionApprovalRound[] = roundRows.map((round) => ({
    id: round.id,
    status: round.status,
    requester: person(round.requesterId),
    approver: person(round.approverId),
    decidedBy: round.decidedById ? person(round.decidedById) : null,
    comment: round.comment,
    requestedAt: round.createdAt,
    decidedAt: round.decidedAt,
  }));
  return {
    requisition,
    reference: requisitionReference(requisition.number),
    requestedBy: person(requisition.requestedById),
    hiringManager: requisition.hiringManagerId ? person(requisition.hiringManagerId) : null,
    rounds,
    pending: rounds.find((round) => round.status === "pending") ?? null,
    job,
  };
}

/** Members who may decide this requisition: active, holding `requisitions:approve`, able to see it. */
export async function listEligibleRequisitionApprovers(
  workspaceId: string,
  requisition: Pick<JobRequisition, "department" | "region" | "requestedById">,
): Promise<Array<{ userId: string; name: string; email: string }>> {
  const members = await db
    .select({ userId: member.userId, role: member.role, name: user.name, email: user.email })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(and(eq(member.organizationId, workspaceId), eq(member.status, "active")))
    .orderBy(user.name);
  const policies = new Map<string, Awaited<ReturnType<typeof getRolePolicy>>>();
  const eligible: Array<{ userId: string; name: string; email: string }> = [];
  for (const row of members) {
    let policy = policies.get(row.role);
    if (!policy) {
      policy = await getRolePolicy(workspaceId, row.role);
      policies.set(row.role, policy);
    }
    if (
      isEligibleRequisitionApprover(
        { userId: row.userId, permissions: policy.permissions, scope: policy.scope },
        requisition,
      )
    ) {
      eligible.push({ userId: row.userId, name: row.name, email: row.email });
    }
  }
  return eligible;
}

/** Active members who can be named hiring manager. */
export async function listRequisitionHiringManagers(
  workspaceId: string,
): Promise<Array<{ userId: string; name: string }>> {
  return db
    .select({ userId: member.userId, name: user.name })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(and(eq(member.organizationId, workspaceId), eq(member.status, "active")))
    .orderBy(user.name);
}

async function isActiveMember(workspaceId: string, userId: string): Promise<boolean> {
  const [row] = await db
    .select({ userId: member.userId })
    .from(member)
    .where(and(eq(member.organizationId, workspaceId), eq(member.userId, userId), eq(member.status, "active")))
    .limit(1);
  return Boolean(row);
}

/** Pending rounds assigned to the actor, oldest first. */
export async function listRequisitionApprovalsForMe(actor: RequisitionActor) {
  if (!has(actor, "requisitions:approve")) return [];
  const rows = await db
    .select({
      approvalId: jobRequisitionApprovals.id,
      requisitionId: jobRequisitions.id,
      number: jobRequisitions.number,
      title: jobRequisitions.title,
      requesterId: jobRequisitionApprovals.requesterId,
      requestedAt: jobRequisitionApprovals.createdAt,
    })
    .from(jobRequisitionApprovals)
    .innerJoin(
      jobRequisitions,
      and(
        eq(jobRequisitions.id, jobRequisitionApprovals.requisitionId),
        eq(jobRequisitions.workspaceId, actor.workspaceId),
      ),
    )
    .where(
      and(
        eq(jobRequisitionApprovals.workspaceId, actor.workspaceId),
        eq(jobRequisitionApprovals.status, "pending"),
        eq(jobRequisitionApprovals.approverId, actor.userId),
      ),
    )
    .orderBy(asc(jobRequisitionApprovals.createdAt));
  const names = await userNames(rows.map((row) => row.requesterId));
  return rows.map((row) => ({
    ...row,
    reference: requisitionReference(row.number),
    requesterName: names.get(row.requesterId) ?? "",
  }));
}

// ---------------------------------------------------------------------------
// Side effects
// ---------------------------------------------------------------------------

type RequisitionWebhook =
  | "requisition.created"
  | "requisition.submitted"
  | "requisition.approved"
  | "requisition.rejected"
  | "requisition.cancelled";

/** API and webhook shape of a requisition. */
export function serializeRequisition(
  requisition: JobRequisition,
  extra: { jobId?: string | null; approverId?: string | null } = {},
) {
  return {
    id: requisition.id,
    reference: requisitionReference(requisition.number),
    title: requisition.title,
    department: requisition.department,
    location: requisition.location,
    region: requisition.region,
    employmentType: requisition.employmentType,
    workplaceType: requisition.workplaceType,
    openings: requisition.openings,
    salaryMin: requisition.salaryMin,
    salaryMax: requisition.salaryMax,
    currency: requisition.currency,
    salaryPeriod: requisition.salaryPeriod,
    targetStartDate: requisition.targetStartDate,
    reason: requisition.reason,
    justification: requisition.justification,
    hiringManagerId: requisition.hiringManagerId,
    requestedById: requisition.requestedById,
    status: requisition.status,
    approverId: extra.approverId ?? null,
    jobId: extra.jobId ?? null,
    decidedAt: requisition.decidedAt ? requisition.decidedAt.toISOString() : null,
    createdAt: requisition.createdAt.toISOString(),
    updatedAt: requisition.updatedAt.toISOString(),
  };
}

export type SerializedRequisition = ReturnType<typeof serializeRequisition>;

/** The API shape, with the pending approver and the linked job filled in. */
export async function serializeRequisitionDetail(detail: RequisitionDetail) {
  return {
    ...serializeRequisition(detail.requisition, {
      jobId: detail.job?.id ?? null,
      approverId: detail.pending?.approver.id ?? null,
    }),
    approvals: detail.rounds.map((round) => ({
      id: round.id,
      status: round.status,
      requesterId: round.requester.id,
      approverId: round.approver.id,
      decidedById: round.decidedBy?.id ?? null,
      comment: round.comment,
      requestedAt: round.requestedAt.toISOString(),
      decidedAt: round.decidedAt ? round.decidedAt.toISOString() : null,
    })),
  };
}

async function announce(
  actor: RequisitionActor,
  event: RequisitionWebhook,
  requisition: JobRequisition,
  extra: Record<string, unknown> = {},
) {
  try {
    await emitWebhookEvent(
      actor.workspaceId,
      event,
      { requisition: serializeRequisition(requisition), ...extra },
      { actorId: actor.userId },
    );
  } catch (error) {
    log.error({ error, requisitionId: requisition.id, event }, "requisition event delivery failed");
  }
}

async function audit(
  actor: RequisitionActor,
  action: string,
  requisitionId: string,
  metadata: Record<string, unknown> = {},
  severity: "info" | "warning" = "info",
) {
  await logAuditEvent({
    workspaceId: actor.workspaceId,
    actorId: actor.userId,
    actorEmail: actor.email ?? undefined,
    action,
    resourceType: "requisition",
    resourceId: requisitionId,
    severity,
    metadata,
  });
}

function requisitionHref(id: string) {
  return `/dashboard/requisitions/${id}`;
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

function createScopeFailure(
  actor: RequisitionActor,
  values: { department: string | null; region: string | null },
): RequisitionFailureCode | null {
  const { scope } = actor;
  if (scope.jobAccess === "all" && scope.departments.length === 0 && scope.regions.length === 0) return null;
  const matches = (allowed: readonly string[], value: string | null) =>
    allowed.length === 0 ||
    (Boolean(value) && allowed.some((item) => item.toLocaleLowerCase() === value!.toLocaleLowerCase()));
  if (!matches(scope.regions, values.region)) return "createScopeRegions";
  if (!matches(scope.departments, values.department)) return "createScopeDepartment";
  return null;
}

export async function createRequisition(
  actor: RequisitionActor,
  input: RequisitionCreateInput,
): Promise<RequisitionResult<{ requisition: JobRequisition }>> {
  if (!has(actor, "requisitions:request")) return fail("notPermitted");
  const scopeFailure = createScopeFailure(actor, input);
  if (scopeFailure) return fail(scopeFailure);
  if (input.hiringManagerId && !(await isActiveMember(actor.workspaceId, input.hiringManagerId))) {
    return fail("hiringManagerNotEligible");
  }

  let created: JobRequisition | undefined;
  for (let attempt = 0; attempt < 5 && !created; attempt += 1) {
    try {
      created = await db.transaction(async (tx) => {
        const [last] = await tx
          .select({ value: max(jobRequisitions.number) })
          .from(jobRequisitions)
          .where(eq(jobRequisitions.workspaceId, actor.workspaceId));
        const [row] = await tx
          .insert(jobRequisitions)
          .values({
            workspaceId: actor.workspaceId,
            number: (last?.value ?? 0) + 1,
            title: input.title,
            department: input.department,
            location: input.location,
            region: input.region,
            employmentType: input.employmentType,
            workplaceType: input.workplaceType,
            openings: input.openings,
            salaryMin: input.salaryMin,
            salaryMax: input.salaryMax,
            currency: input.currency,
            salaryPeriod: input.salaryPeriod,
            targetStartDate: input.targetStartDate,
            reason: input.reason,
            justification: input.justification,
            hiringManagerId: input.hiringManagerId,
            requestedById: actor.userId,
          })
          .returning();
        return row;
      });
    } catch (error) {
      // Two requisitions created at once may pick the same number; retry.
      if (!isUniqueViolation(error)) throw error;
    }
  }
  if (!created) throw new Error("Could not number the requisition.");

  await audit(actor, "requisition.created", created.id, { number: created.number });
  await announce(actor, "requisition.created", created);
  return { ok: true, requisition: created };
}

export async function updateRequisition(
  actor: RequisitionActor,
  id: string,
  patch: RequisitionUpdateInput,
): Promise<RequisitionResult<{ requisition: JobRequisition }>> {
  if (!has(actor, "requisitions:request")) return fail("notPermitted");
  const requisition = await loadRequisition(actor, id);
  if (!requisition) return fail("requisitionNotFound");
  if (!canManageRequisition(actor, requisition)) return fail("approvalNotAllowed");
  if (!canEditRequisition(requisition.status)) return fail("requisitionNotEditable");

  const changes: Partial<typeof jobRequisitions.$inferInsert> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) (changes as Record<string, unknown>)[key] = value;
  }
  const merged = { ...requisition, ...changes };
  if (
    typeof merged.salaryMin === "number" &&
    typeof merged.salaryMax === "number" &&
    merged.salaryMin > merged.salaryMax
  ) {
    return fail("invalidInput");
  }
  const scopeFailure = createScopeFailure(actor, { department: merged.department ?? null, region: merged.region ?? null });
  if (scopeFailure) return fail(scopeFailure);
  if (
    changes.hiringManagerId &&
    changes.hiringManagerId !== requisition.hiringManagerId &&
    !(await isActiveMember(actor.workspaceId, changes.hiringManagerId))
  ) {
    return fail("hiringManagerNotEligible");
  }
  if (Object.keys(changes).length === 0) return { ok: true, requisition };

  const [updated] = await db
    .update(jobRequisitions)
    .set({ ...changes, updatedAt: new Date() })
    .where(
      and(
        eq(jobRequisitions.id, requisition.id),
        inArray(jobRequisitions.status, ["draft", "rejected"]),
      ),
    )
    .returning();
  if (!updated) return fail("requisitionNotEditable");
  await audit(actor, "requisition.updated", updated.id, { fields: Object.keys(changes) });
  return { ok: true, requisition: updated };
}

async function oversightIds(workspaceId: string): Promise<string[]> {
  const rows = await db
    .select({ userId: member.userId })
    .from(member)
    .where(and(eq(member.organizationId, workspaceId), sql`${member.role} in ('owner', 'admin')`, eq(member.status, "active")));
  return rows.map((row) => row.userId);
}

/** Send a draft (or a rejected request, after changes) to one approver. */
export async function submitRequisition(
  actor: RequisitionActor,
  id: string,
  approverId: string,
): Promise<RequisitionResult<{ requisition: JobRequisition; approval: JobRequisitionApproval }>> {
  if (!has(actor, "requisitions:request")) return fail("notPermitted");
  const requisition = await loadRequisition(actor, id);
  if (!requisition) return fail("requisitionNotFound");
  if (!canManageRequisition(actor, requisition)) return fail("approvalNotAllowed");
  if (!canSubmitRequisition(requisition.status)) return fail("requisitionNotSubmittable");
  if (approverId === requisition.requestedById || approverId === actor.userId) {
    return fail("approverIsRequester");
  }
  const approvers = await listEligibleRequisitionApprovers(actor.workspaceId, requisition);
  if (!approvers.some((approver) => approver.userId === approverId)) return fail("approverNotEligible");

  let result: { requisition: JobRequisition; approval: JobRequisitionApproval } | null = null;
  try {
    result = await db.transaction(async (tx) => {
      const [moved] = await tx
        .update(jobRequisitions)
        .set({ status: "pending_approval", updatedAt: new Date() })
        .where(
          and(
            eq(jobRequisitions.id, requisition.id),
            inArray(jobRequisitions.status, ["draft", "rejected"]),
          ),
        )
        .returning();
      if (!moved) return null;
      const [approval] = await tx
        .insert(jobRequisitionApprovals)
        .values({
          workspaceId: actor.workspaceId,
          requisitionId: requisition.id,
          requesterId: actor.userId,
          approverId,
        })
        .returning();
      return { requisition: moved, approval: approval! };
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    return fail("requisitionNotSubmittable");
  }
  if (!result) return fail("requisitionNotSubmittable");

  const reference = requisitionReference(requisition.number);
  const oversight = await oversightIds(actor.workspaceId);
  await createNotification({
    workspaceId: actor.workspaceId,
    recipientIds: [approverId, ...oversight].filter((recipient) => recipient !== actor.userId),
    actorId: actor.userId,
    type: "requisition.approval_requested",
    title: `Approval requested: ${requisition.title}`,
    body: `${reference} needs your decision before a job is opened.`,
    href: requisitionHref(requisition.id),
    metadata: { requisitionId: requisition.id, approvalId: result.approval.id },
    copy: { key: "requisitionApprovalRequested", values: { title: requisition.title, reference } },
    dedupeKey: `requisition:${result.approval.id}:requested`,
  });
  await audit(actor, "requisition.approval_requested", requisition.id, {
    approvalId: result.approval.id,
    approverId,
  });
  await announce(actor, "requisition.submitted", result.requisition, { approverId });
  return { ok: true, ...result };
}

/** Approve or reject the pending round assigned to the actor. Rejecting needs a comment. */
export async function decideRequisition(
  actor: RequisitionActor,
  id: string,
  decision: "approved" | "rejected",
  comment?: string | null,
): Promise<RequisitionResult<{ requisition: JobRequisition }>> {
  if (!has(actor, "requisitions:approve")) return fail("notPermitted");
  const requisition = await loadRequisition(actor, id);
  if (!requisition) return fail("requisitionNotFound");
  const round = await pendingRound(requisition.id);
  if (!round) return fail("approvalNotFound");
  if (round.approverId !== actor.userId) return fail("notAssignedApprover");
  if (requisition.requestedById === actor.userId) return fail("approverIsRequester");
  const note = comment?.trim() || null;
  if (decision === "rejected" && !note) return fail("commentRequired");

  const now = new Date();
  const updated = await db.transaction(async (tx) => {
    const [closed] = await tx
      .update(jobRequisitionApprovals)
      .set({ status: decision, comment: note, decidedAt: now, decidedById: actor.userId, updatedAt: now })
      .where(and(eq(jobRequisitionApprovals.id, round.id), eq(jobRequisitionApprovals.status, "pending")))
      .returning();
    if (!closed) return null;
    const [next] = await tx
      .update(jobRequisitions)
      .set({ status: decision, decidedAt: now, updatedAt: now })
      .where(and(eq(jobRequisitions.id, requisition.id), eq(jobRequisitions.status, "pending_approval")))
      .returning();
    return next ?? null;
  });
  if (!updated) return fail("approvalAlreadyDecided");

  const reference = requisitionReference(requisition.number);
  const recipients = [round.requesterId, requisition.requestedById, requisition.hiringManagerId]
    .filter((recipient): recipient is string => Boolean(recipient) && recipient !== actor.userId);
  await createNotification({
    workspaceId: actor.workspaceId,
    recipientIds: [...new Set(recipients)],
    actorId: actor.userId,
    type: decision === "approved" ? "requisition.approved" : "requisition.rejected",
    title: `${decision === "approved" ? "Requisition approved" : "Requisition rejected"}: ${requisition.title}`,
    body: note ?? undefined,
    href: requisitionHref(requisition.id),
    metadata: { requisitionId: requisition.id, approvalId: round.id },
    copy: {
      key: decision === "approved" ? "requisitionApproved" : "requisitionRejected",
      values: { title: requisition.title, reference },
    },
    dedupeKey: `requisition:${round.id}:${decision}`,
  });
  await audit(
    actor,
    decision === "approved" ? "requisition.approved" : "requisition.rejected",
    requisition.id,
    { approvalId: round.id, comment: note },
    decision === "rejected" ? "warning" : "info",
  );
  await announce(actor, decision === "approved" ? "requisition.approved" : "requisition.rejected", updated, {
    approvalId: round.id,
    comment: note,
  });
  return { ok: true, requisition: updated };
}

/** Take a pending round back: the requisition returns to draft. */
export async function withdrawRequisitionApproval(
  actor: RequisitionActor,
  id: string,
): Promise<RequisitionResult<{ requisition: JobRequisition }>> {
  if (!has(actor, "requisitions:request")) return fail("notPermitted");
  const requisition = await loadRequisition(actor, id);
  if (!requisition) return fail("requisitionNotFound");
  if (!canManageRequisition(actor, requisition)) return fail("approvalNotAllowed");
  const round = await pendingRound(requisition.id);
  if (!round) return fail("approvalNotFound");

  const now = new Date();
  const updated = await db.transaction(async (tx) => {
    const [closed] = await tx
      .update(jobRequisitionApprovals)
      .set({ status: "cancelled", decidedAt: now, decidedById: actor.userId, updatedAt: now })
      .where(and(eq(jobRequisitionApprovals.id, round.id), eq(jobRequisitionApprovals.status, "pending")))
      .returning();
    if (!closed) return null;
    const [next] = await tx
      .update(jobRequisitions)
      .set({ status: "draft", updatedAt: now })
      .where(and(eq(jobRequisitions.id, requisition.id), eq(jobRequisitions.status, "pending_approval")))
      .returning();
    return next ?? null;
  });
  if (!updated) return fail("approvalAlreadyDecided");

  const reference = requisitionReference(requisition.number);
  await createNotification({
    workspaceId: actor.workspaceId,
    recipientIds: [round.approverId].filter((recipient) => recipient !== actor.userId),
    actorId: actor.userId,
    type: "requisition.cancelled",
    title: `Approval request withdrawn: ${requisition.title}`,
    href: requisitionHref(requisition.id),
    metadata: { requisitionId: requisition.id, approvalId: round.id },
    copy: { key: "requisitionWithdrawn", values: { title: requisition.title, reference } },
    dedupeKey: `requisition:${round.id}:withdrawn`,
  });
  await audit(actor, "requisition.approval_withdrawn", requisition.id, { approvalId: round.id });
  return { ok: true, requisition: updated };
}

/** Hand the pending round to another eligible approver. */
export async function reassignRequisitionApproval(
  actor: RequisitionActor,
  id: string,
  approverId: string,
): Promise<RequisitionResult<{ requisition: JobRequisition }>> {
  if (!has(actor, "requisitions:request")) return fail("notPermitted");
  const requisition = await loadRequisition(actor, id);
  if (!requisition) return fail("requisitionNotFound");
  if (!canManageRequisition(actor, requisition)) return fail("approvalNotAllowed");
  const round = await pendingRound(requisition.id);
  if (!round) return fail("approvalNotFound");
  if (approverId === requisition.requestedById || approverId === round.requesterId) {
    return fail("approverIsRequester");
  }
  const approvers = await listEligibleRequisitionApprovers(actor.workspaceId, requisition);
  if (!approvers.some((approver) => approver.userId === approverId)) return fail("approverNotEligible");

  const [moved] = await db
    .update(jobRequisitionApprovals)
    .set({ approverId, updatedAt: new Date() })
    .where(and(eq(jobRequisitionApprovals.id, round.id), eq(jobRequisitionApprovals.status, "pending")))
    .returning();
  if (!moved) return fail("approvalAlreadyDecided");

  const reference = requisitionReference(requisition.number);
  await createNotification({
    workspaceId: actor.workspaceId,
    recipientIds: [approverId].filter((recipient) => recipient !== actor.userId),
    actorId: actor.userId,
    type: "requisition.approval_requested",
    title: `Approval requested: ${requisition.title}`,
    body: `${reference} needs your decision before a job is opened.`,
    href: requisitionHref(requisition.id),
    metadata: { requisitionId: requisition.id, approvalId: round.id },
    copy: { key: "requisitionApprovalRequested", values: { title: requisition.title, reference } },
    dedupeKey: `requisition:${round.id}:assigned:${approverId}`,
  });
  await audit(actor, "requisition.reassigned", requisition.id, {
    approvalId: round.id,
    from: round.approverId,
    to: approverId,
  });
  return { ok: true, requisition };
}

/** Call a requisition off. A pending round is cancelled with it. */
export async function cancelRequisition(
  actor: RequisitionActor,
  id: string,
): Promise<RequisitionResult<{ requisition: JobRequisition }>> {
  if (!has(actor, "requisitions:request")) return fail("notPermitted");
  const requisition = await loadRequisition(actor, id);
  if (!requisition) return fail("requisitionNotFound");
  if (!canManageRequisition(actor, requisition)) return fail("approvalNotAllowed");
  if (!canCancelRequisition(requisition.status)) return fail("requisitionNotCancellable");
  if (await liveJobFor(actor.workspaceId, requisition.id)) return fail("requisitionHasJob");

  const now = new Date();
  const result = await db.transaction(async (tx) => {
    const [round] = await tx
      .update(jobRequisitionApprovals)
      .set({ status: "cancelled", decidedAt: now, decidedById: actor.userId, updatedAt: now })
      .where(
        and(
          eq(jobRequisitionApprovals.requisitionId, requisition.id),
          eq(jobRequisitionApprovals.status, "pending"),
        ),
      )
      .returning();
    const [next] = await tx
      .update(jobRequisitions)
      .set({ status: "cancelled", updatedAt: now })
      .where(
        and(
          eq(jobRequisitions.id, requisition.id),
          inArray(jobRequisitions.status, ["draft", "pending_approval", "approved", "rejected"]),
        ),
      )
      .returning();
    return next ? { requisition: next, round: round ?? null } : null;
  });
  if (!result) return fail("requisitionNotCancellable");

  const reference = requisitionReference(requisition.number);
  const recipients = [result.round?.approverId, requisition.hiringManagerId, requisition.requestedById].filter(
    (recipient): recipient is string => Boolean(recipient) && recipient !== actor.userId,
  );
  await createNotification({
    workspaceId: actor.workspaceId,
    recipientIds: [...new Set(recipients)],
    actorId: actor.userId,
    type: "requisition.cancelled",
    title: `Requisition cancelled: ${requisition.title}`,
    href: requisitionHref(requisition.id),
    metadata: { requisitionId: requisition.id },
    copy: { key: "requisitionCancelled", values: { title: requisition.title, reference } },
    dedupeKey: `requisition:${requisition.id}:cancelled`,
  });
  await audit(actor, "requisition.cancelled", requisition.id, { approvalId: result.round?.id ?? null });
  await announce(actor, "requisition.cancelled", result.requisition);
  return { ok: true, requisition: result.requisition };
}

/**
 * Check that a job may be created from this requisition: approved, visible to
 * the actor, and with no live job yet. Creating the job itself is the job
 * service's work (see createJobFromRequisitionAction).
 */
export async function requisitionReadyForJob(
  actor: RequisitionActor,
  id: string,
): Promise<RequisitionResult<{ requisition: JobRequisition }>> {
  if (!has(actor, "requisitions:view") || !has(actor, "jobs:create")) return fail("notPermitted");
  const requisition = await loadRequisition(actor, id);
  if (!requisition) return fail("requisitionNotFound");
  if (!canCreateJobFromRequisition(requisition.status)) return fail("requisitionNotApproved");
  if (await liveJobFor(actor.workspaceId, requisition.id)) return fail("requisitionHasJob");
  return { ok: true, requisition };
}

export async function recordJobCreatedFromRequisition(
  actor: RequisitionActor,
  requisitionId: string,
  jobId: string,
) {
  await audit(actor, "requisition.job_created", requisitionId, { jobId });
}

/** Requisition shown on a job's overview, if the viewer may see requisitions. */
export async function getJobRequisitionSummary(
  actor: RequisitionActor,
  requisitionId: string | null,
): Promise<{ id: string; reference: string; title: string; status: RequisitionStatus } | null> {
  if (!requisitionId || !has(actor, "requisitions:view")) return null;
  const requisition = await loadRequisition(actor, requisitionId);
  if (!requisition) return null;
  return {
    id: requisition.id,
    reference: requisitionReference(requisition.number),
    title: requisition.title,
    status: requisition.status,
  };
}

/** Whether jobs need an approved requisition before they are first published. */
export async function getRequireRequisitionSetting(workspaceId: string): Promise<boolean> {
  const [row] = await db
    .select({ required: workspaceSettings.requireRequisitionToPublish })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);
  return row?.required ?? false;
}

export { requisitionVisibleUnderScope };
