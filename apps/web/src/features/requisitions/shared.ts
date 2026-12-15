import { z } from "zod";

import type { Permission, RoleScope } from "@/features/workspaces/permissions";

/**
 * Job requisitions: a request to open headcount that a named person approves
 * before a job is created from it. Client-safe: the rules here are shared by
 * the service, the dashboard and the tests.
 */

export const REQUISITION_STATUSES = [
  "draft",
  "pending_approval",
  "approved",
  "rejected",
  "cancelled",
  "filled",
] as const;
export type RequisitionStatus = (typeof REQUISITION_STATUSES)[number];

export const REQUISITION_REASONS = ["new_role", "replacement", "growth", "other"] as const;
export type RequisitionReason = (typeof REQUISITION_REASONS)[number];

export const REQUISITION_EMPLOYMENT_TYPES = ["full_time", "part_time", "contract", "internship"] as const;
export const REQUISITION_WORKPLACE_TYPES = ["remote", "hybrid", "onsite"] as const;
export const REQUISITION_SALARY_PERIODS = ["annual", "monthly", "hourly"] as const;

export type RequisitionApprovalStatus = "pending" | "approved" | "rejected" | "cancelled";

export const REQUISITION_FAILURE_CODES = [
  "requisitionNotFound",
  "notPermitted",
  "invalidInput",
  "requisitionNotEditable",
  "requisitionNotSubmittable",
  "requisitionNotCancellable",
  "requisitionNotApproved",
  "requisitionHasJob",
  "approverIsRequester",
  "approverNotEligible",
  "hiringManagerNotEligible",
  "approvalNotFound",
  "approvalAlreadyDecided",
  "notAssignedApprover",
  "approvalNotAllowed",
  "commentRequired",
  "createScopeRegions",
  "createScopeDepartment",
] as const;
export type RequisitionFailureCode = (typeof REQUISITION_FAILURE_CODES)[number];

export type RequisitionResult<T> =
  | ({ ok: true } & T)
  | { ok: false; code: RequisitionFailureCode };

export function isRequisitionFailureCode(value: unknown): value is RequisitionFailureCode {
  return (
    typeof value === "string" &&
    (REQUISITION_FAILURE_CODES as readonly string[]).includes(value)
  );
}

/** REQ-0001, REQ-0042, REQ-12345. */
export function requisitionReference(number: number): string {
  return `REQ-${String(number).padStart(4, "0")}`;
}

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((value) => (value ? value : null));

const optionalAmount = z
  .union([z.number(), z.string()])
  .nullish()
  .transform((value, ctx) => {
    if (value === null || value === undefined || value === "") return null;
    const number = typeof value === "number" ? value : Number(value);
    if (!Number.isInteger(number) || number < 0 || number > 2_000_000_000) {
      ctx.addIssue({ code: "custom", message: "Enter a whole, positive amount." });
      return z.NEVER;
    }
    return number;
  });

/**
 * Every field a requisition carries. `undefined` leaves a field alone on an
 * update; `null` (or an empty string) clears a clearable one.
 */
const fieldsShape = {
  title: z.string().trim().min(3).max(200),
  department: optionalText(120),
  location: optionalText(200),
  region: optionalText(120),
  employmentType: z.enum(REQUISITION_EMPLOYMENT_TYPES),
  workplaceType: z.enum(REQUISITION_WORKPLACE_TYPES),
  openings: z.coerce.number().int().min(1).max(500),
  salaryMin: optionalAmount,
  salaryMax: optionalAmount,
  currency: z
    .string()
    .trim()
    .nullish()
    .transform((value, ctx) => {
      if (!value) return null;
      if (!/^[a-zA-Z]{3}$/.test(value)) {
        ctx.addIssue({ code: "custom", message: "Use a three-letter currency code." });
        return z.NEVER;
      }
      return value.toUpperCase();
    }),
  salaryPeriod: z
    .enum(REQUISITION_SALARY_PERIODS)
    .nullish()
    .or(z.literal("").transform(() => null))
    .transform((value) => value ?? null),
  targetStartDate: z
    .string()
    .trim()
    .nullish()
    .transform((value, ctx) => {
      if (!value) return null;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
        ctx.addIssue({ code: "custom", message: "Use a YYYY-MM-DD date." });
        return z.NEVER;
      }
      return value;
    }),
  reason: z.enum(REQUISITION_REASONS),
  justification: optionalText(4000),
  hiringManagerId: optionalText(200),
};

function salaryRangeIsOrdered(
  value: { salaryMin?: number | null; salaryMax?: number | null },
  ctx: z.RefinementCtx,
) {
  if (
    typeof value.salaryMin === "number" &&
    typeof value.salaryMax === "number" &&
    value.salaryMin > value.salaryMax
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["salaryMax"],
      message: "The maximum salary must not be below the minimum.",
    });
  }
}

/** A new requisition: a title is required, everything else has a default. */
export const requisitionCreateSchema = z
  .object({
    ...fieldsShape,
    employmentType: fieldsShape.employmentType.default("full_time"),
    workplaceType: fieldsShape.workplaceType.default("onsite"),
    openings: fieldsShape.openings.default(1),
    reason: fieldsShape.reason.default("new_role"),
  })
  .superRefine(salaryRangeIsOrdered);
export type RequisitionCreateInput = z.output<typeof requisitionCreateSchema>;

/** A partial edit. Only the keys present change. */
export const requisitionUpdateSchema = z
  .object(fieldsShape)
  .partial()
  .superRefine(salaryRangeIsOrdered);
export type RequisitionUpdateInput = z.output<typeof requisitionUpdateSchema>;

/** Statuses in which the requester may still change the request. */
export function canEditRequisition(status: RequisitionStatus): boolean {
  return status === "draft" || status === "rejected";
}

/** A draft, or a rejected request being sent again after changes. */
export function canSubmitRequisition(status: RequisitionStatus): boolean {
  return status === "draft" || status === "rejected";
}

/** Filled and cancelled requisitions are history; anything else can be called off. */
export function canCancelRequisition(status: RequisitionStatus): boolean {
  return status !== "filled" && status !== "cancelled";
}

export function canCreateJobFromRequisition(status: RequisitionStatus): boolean {
  return status === "approved";
}

/**
 * Whether a person may manage (edit, submit, withdraw, reassign, cancel) a
 * requisition: whoever asked for it, or an owner or admin.
 */
export function canManageRequisition(
  actor: { userId: string; role: string },
  requisition: { requestedById: string },
): boolean {
  return (
    requisition.requestedById === actor.userId ||
    actor.role === "owner" ||
    actor.role === "admin"
  );
}

function allowedBy(allowed: readonly string[], value: string | null | undefined): boolean {
  return (
    allowed.length === 0 ||
    (Boolean(value) &&
      allowed.some((item) => item.toLocaleLowerCase() === value!.toLocaleLowerCase()))
  );
}

function unrestricted(scope: RoleScope): boolean {
  return scope.jobAccess === "all" && scope.departments.length === 0 && scope.regions.length === 0;
}

/**
 * Role scope applied to a requisition, mirroring jobs: department and region
 * lists are case-insensitive allow-lists, and "assigned only" access sees
 * nothing it is not part of. People involved (the requester, the hiring
 * manager, an approver) always see it.
 */
export function requisitionVisibleUnderScope(
  scope: RoleScope,
  requisition: { department: string | null; region: string | null },
  involved: boolean,
): boolean {
  if (involved || unrestricted(scope)) return true;
  if (scope.jobAccess !== "all") return false;
  return allowedBy(scope.departments, requisition.department) && allowedBy(scope.regions, requisition.region);
}

/** Who may decide a requisition: holds `requisitions:approve`, sees it, did not ask for it. */
export function isEligibleRequisitionApprover(
  candidate: { userId: string; permissions: readonly Permission[]; scope: RoleScope },
  requisition: { department: string | null; region: string | null; requestedById: string },
): boolean {
  if (candidate.userId === requisition.requestedById) return false;
  if (!candidate.permissions.includes("requisitions:approve")) return false;
  return requisitionVisibleUnderScope(candidate.scope, requisition, false);
}

/**
 * The publish gate. When the workspace requires requisitions, a job may only go
 * live for the first time if it was created from an approved (or since filled)
 * requisition. Reopening a job that was already published is never blocked.
 */
export function requisitionPublishBlocked(input: {
  required: boolean;
  publishedBefore: boolean;
  requisitionStatus: RequisitionStatus | null;
}): boolean {
  if (!input.required || input.publishedBefore) return false;
  return input.requisitionStatus !== "approved" && input.requisitionStatus !== "filled";
}
