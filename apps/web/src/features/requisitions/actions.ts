"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { db, workspaceSettings } from "@harly/db";

import { assertNotDemo } from "@/features/demo/assert-not-demo";
import { createJob } from "@/features/jobs/data";
import { checkJobCreateScope } from "@/features/jobs/status";
import { requirePermission } from "@/features/workspaces/permissions-server";
import { getTranslations } from "@/i18n/server";
import { logAuditEvent } from "@/lib/audit-log";
import { newJobBase } from "@/lib/mcp/tools/jobs/helpers";

import {
  cancelRequisition,
  createRequisition,
  decideRequisition,
  reassignRequisitionApproval,
  recordJobCreatedFromRequisition,
  requisitionReadyForJob,
  sessionRequisitionActor,
  submitRequisition,
  updateRequisition,
  withdrawRequisitionApproval,
} from "./service";
import {
  requisitionCreateSchema,
  requisitionUpdateSchema,
  type RequisitionFailureCode,
} from "./shared";

/**
 * Dashboard actions for requisitions. Each returns `{ success, code, error }`
 * with a translated message, never a thrown one (production redacts those).
 */

export type RequisitionActionState = {
  success: boolean;
  code?: RequisitionFailureCode;
  error?: string;
  id?: string;
  jobId?: string;
};

async function failure(code: RequisitionFailureCode): Promise<RequisitionActionState> {
  const t = await getTranslations("features.requisitions.errors");
  return { success: false, code, error: t(code) };
}

function refresh(id?: string) {
  revalidatePath("/dashboard/requisitions");
  if (id) revalidatePath(`/dashboard/requisitions/${id}`);
  revalidatePath("/dashboard");
}

export async function createRequisitionAction(input: unknown): Promise<RequisitionActionState> {
  assertNotDemo();
  const parsed = requisitionCreateSchema.safeParse(input);
  if (!parsed.success) return failure("invalidInput");
  const result = await createRequisition(await sessionRequisitionActor(), parsed.data);
  if (!result.ok) return failure(result.code);
  refresh(result.requisition.id);
  return { success: true, id: result.requisition.id };
}

export async function updateRequisitionAction(id: string, input: unknown): Promise<RequisitionActionState> {
  assertNotDemo();
  const parsed = requisitionUpdateSchema.safeParse(input);
  if (!parsed.success) return failure("invalidInput");
  const result = await updateRequisition(await sessionRequisitionActor(), String(id), parsed.data);
  if (!result.ok) return failure(result.code);
  refresh(result.requisition.id);
  return { success: true, id: result.requisition.id };
}

export async function submitRequisitionAction(id: string, approverId: string): Promise<RequisitionActionState> {
  assertNotDemo();
  const result = await submitRequisition(await sessionRequisitionActor(), String(id), String(approverId ?? ""));
  if (!result.ok) return failure(result.code);
  refresh(result.requisition.id);
  return { success: true, id: result.requisition.id };
}

const decideSchema = z.object({
  decision: z.enum(["approved", "rejected"]),
  comment: z.string().trim().max(2000).optional(),
});

export async function decideRequisitionAction(
  id: string,
  input: z.input<typeof decideSchema>,
): Promise<RequisitionActionState> {
  assertNotDemo();
  const parsed = decideSchema.safeParse(input);
  if (!parsed.success) return failure("invalidInput");
  const result = await decideRequisition(
    await sessionRequisitionActor(),
    String(id),
    parsed.data.decision,
    parsed.data.comment,
  );
  if (!result.ok) return failure(result.code);
  refresh(result.requisition.id);
  return { success: true, id: result.requisition.id };
}

export async function withdrawRequisitionApprovalAction(id: string): Promise<RequisitionActionState> {
  assertNotDemo();
  const result = await withdrawRequisitionApproval(await sessionRequisitionActor(), String(id));
  if (!result.ok) return failure(result.code);
  refresh(result.requisition.id);
  return { success: true, id: result.requisition.id };
}

export async function reassignRequisitionApprovalAction(
  id: string,
  approverId: string,
): Promise<RequisitionActionState> {
  assertNotDemo();
  const result = await reassignRequisitionApproval(
    await sessionRequisitionActor(),
    String(id),
    String(approverId ?? ""),
  );
  if (!result.ok) return failure(result.code);
  refresh(result.requisition.id);
  return { success: true, id: result.requisition.id };
}

export async function cancelRequisitionAction(id: string): Promise<RequisitionActionState> {
  assertNotDemo();
  const result = await cancelRequisition(await sessionRequisitionActor(), String(id));
  if (!result.ok) return failure(result.code);
  refresh(result.requisition.id);
  return { success: true, id: result.requisition.id };
}

function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    if ((current as { code?: string }).code === "23505") return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * Create a draft job from an approved requisition: title, department,
 * location, employment and workplace type, openings and pay come across, and
 * the job remembers the requisition it came from.
 */
export async function createJobFromRequisitionAction(id: string): Promise<RequisitionActionState> {
  assertNotDemo();
  const actor = await sessionRequisitionActor();
  const ready = await requisitionReadyForJob(actor, String(id));
  if (!ready.ok) return failure(ready.code);
  const { requisition } = ready;
  const scope = await checkJobCreateScope(requisition.department);
  if (!scope.ok) return failure(scope.code);

  const values = {
    ...newJobBase(requisition.title),
    department: requisition.department ?? undefined,
    location: requisition.location ?? undefined,
    jobLocationRegion: requisition.region ?? undefined,
    employmentType: requisition.employmentType,
    workplaceType: requisition.workplaceType,
    openings: requisition.openings,
    salaryMin: requisition.salaryMin ?? undefined,
    salaryMax: requisition.salaryMax ?? undefined,
    currency: requisition.currency ?? undefined,
    salaryPeriod: (requisition.salaryPeriod as "annual" | "monthly" | "hourly" | null) ?? undefined,
  };
  let jobId: string;
  try {
    const job = await createJob(values, { requisitionId: requisition.id });
    jobId = job.id;
  } catch (error) {
    if (isUniqueViolation(error)) return failure("requisitionHasJob");
    throw error;
  }
  await recordJobCreatedFromRequisition(actor, requisition.id, jobId);
  refresh(requisition.id);
  revalidatePath("/dashboard/jobs");
  return { success: true, id: requisition.id, jobId };
}

const settingSchema = z.object({ enabled: z.boolean() });

/** Workspace switch: a job is first published only from an approved requisition. */
export async function saveRequireRequisitionAction(
  enabled: boolean,
): Promise<{ ok: boolean; error?: string }> {
  assertNotDemo();
  const context = await requirePermission("settings:edit");
  const parsed = settingSchema.safeParse({ enabled });
  if (!parsed.success) {
    const t = await getTranslations("features.requisitions.errors");
    return { ok: false, error: t("invalidInput") };
  }
  await db
    .insert(workspaceSettings)
    .values({ organizationId: context.organization.id, requireRequisitionToPublish: parsed.data.enabled })
    .onConflictDoUpdate({
      target: workspaceSettings.organizationId,
      set: { requireRequisitionToPublish: parsed.data.enabled, updatedAt: new Date() },
    });
  await logAuditEvent({
    workspaceId: context.organization.id,
    actorId: context.user.id,
    actorEmail: context.user.email,
    action: parsed.data.enabled
      ? "settings.require_requisition_enabled"
      : "settings.require_requisition_disabled",
    severity: "info",
  });
  revalidatePath("/settings/hiring");
  return { ok: true };
}
