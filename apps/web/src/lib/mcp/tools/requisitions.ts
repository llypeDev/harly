import "server-only";

import { z } from "zod";

import {
  decideRequisition,
  getRequisition,
  listRequisitionApprovalsForMe,
  listRequisitions,
  serializeRequisitionDetail,
  sessionRequisitionActor,
  createRequisition,
  submitRequisition,
} from "@/features/requisitions/service";
import {
  REQUISITION_EMPLOYMENT_TYPES,
  REQUISITION_REASONS,
  REQUISITION_SALARY_PERIODS,
  REQUISITION_STATUSES,
  REQUISITION_WORKPLACE_TYPES,
  requisitionCreateSchema,
  type RequisitionFailureCode,
} from "@/features/requisitions/shared";
import { getTranslations } from "@/i18n/server";

import { defineMcpTool, McpToolError, type McpToolAnnotations, type McpToolDefinition } from "../types";

// Requisitions: headcount requests approved before a job is created. The
// service enforces requisitions:* permissions and role scope itself; these
// tools act as the connected member through their session.

const READ: McpToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
const WRITE: McpToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};

const requisitionIdField = z.uuid().describe("Requisition id (uuid). Get it from requisitions_list.");

function toolCode(code: RequisitionFailureCode): McpToolError["code"] {
  switch (code) {
    case "requisitionNotFound":
    case "approvalNotFound":
      return "not_found";
    case "notPermitted":
    case "notAssignedApprover":
    case "approvalNotAllowed":
    case "createScopeRegions":
    case "createScopeDepartment":
      return "forbidden";
    case "requisitionNotEditable":
    case "requisitionNotSubmittable":
    case "requisitionNotCancellable":
    case "requisitionNotApproved":
    case "requisitionHasJob":
    case "approvalAlreadyDecided":
      return "conflict";
    default:
      return "invalid_input";
  }
}

async function fail(code: RequisitionFailureCode): Promise<never> {
  const t = await getTranslations("features.requisitions.errors");
  throw new McpToolError(t(code), toolCode(code));
}

function requisitionUrl(origin: string, id: string) {
  return `${origin}/dashboard/requisitions/${id}`;
}

const requisitionsList = defineMcpTool({
  name: "requisitions_list",
  title: "List requisitions",
  description:
    "Job requisitions (headcount requests that are approved before a job is created) you can see, most recently updated first: id, reference (REQ-0001), title, department, openings, status (draft, pending_approval, approved, rejected, cancelled, filled), requester, hiring manager and current approver. Filter by status.",
  group: "jobs",
  scope: "jobs:read",
  permission: "requisitions:view",
  annotations: READ,
  input: z.object({
    status: z.enum(REQUISITION_STATUSES).optional().describe("Only requisitions in this status."),
    limit: z.number().int().min(1).max(100).default(25).describe("How many to return (max 100)."),
  }),
  async run(input, ctx) {
    const result = await listRequisitions(await sessionRequisitionActor(), {
      status: input.status,
      limit: input.limit,
    });
    if (!result.ok) return fail(result.code);
    return {
      total: result.total,
      counts: result.counts,
      requisitions: result.items.map((item) => ({
        id: item.id,
        reference: item.reference,
        title: item.title,
        department: item.department,
        openings: item.openings,
        status: item.status,
        requestedBy: item.requestedBy,
        hiringManager: item.hiringManager,
        approver: item.approver,
        updatedAt: item.updatedAt.toISOString(),
        url: requisitionUrl(ctx.appOrigin, item.id),
      })),
    };
  },
});

const requisitionsGet = defineMcpTool({
  name: "requisitions_get",
  title: "Get a requisition",
  description:
    "One requisition with every field and its full approval history (who asked, who approved or rejected, when, and the comment), plus the job created from it, if any.",
  group: "jobs",
  scope: "jobs:read",
  permission: "requisitions:view",
  annotations: READ,
  input: z.object({ requisitionId: requisitionIdField }),
  async run(input, ctx) {
    const result = await getRequisition(await sessionRequisitionActor(), input.requisitionId);
    if (!result.ok) return fail(result.code);
    return {
      ...(await serializeRequisitionDetail(result.detail)),
      url: requisitionUrl(ctx.appOrigin, result.detail.requisition.id),
    };
  },
});

const requisitionsCreate = defineMcpTool({
  name: "requisitions_create",
  title: "Create a requisition",
  description:
    "Create a DRAFT requisition requested by you: a role title plus optional department, location, region, employment and workplace type, openings, salary range, target start date (YYYY-MM-DD), reason and justification. Nothing is sent for approval yet: use requisitions_request_approval next.",
  group: "jobs",
  scope: "jobs:write",
  permission: "requisitions:request",
  annotations: WRITE,
  input: z.object({
    title: z.string().min(3).max(200).describe("Role title."),
    department: z.string().max(120).optional().describe("Department."),
    location: z.string().max(200).optional().describe("Location, as text."),
    region: z.string().max(120).optional().describe("Region, used for role scope."),
    employmentType: z.enum(REQUISITION_EMPLOYMENT_TYPES).optional().describe("Default full_time."),
    workplaceType: z.enum(REQUISITION_WORKPLACE_TYPES).optional().describe("Default onsite."),
    openings: z.number().int().min(1).max(500).optional().describe("How many hires. Default 1."),
    salaryMin: z.number().int().min(0).optional().describe("Minimum salary."),
    salaryMax: z.number().int().min(0).optional().describe("Maximum salary."),
    currency: z.string().length(3).optional().describe("ISO currency code, e.g. EUR."),
    salaryPeriod: z.enum(REQUISITION_SALARY_PERIODS).optional().describe("annual, monthly or hourly."),
    targetStartDate: z.string().optional().describe("YYYY-MM-DD."),
    reason: z.enum(REQUISITION_REASONS).optional().describe("Why the headcount is needed. Default new_role."),
    justification: z.string().max(4000).optional().describe("Free-text justification."),
    hiringManagerId: z.string().optional().describe("userId of an active member (see jobs_list_assignable_members)."),
  }),
  async run(input, ctx) {
    const parsed = requisitionCreateSchema.safeParse(input);
    if (!parsed.success) {
      throw new McpToolError(parsed.error.issues.map((issue) => issue.message).join(" "), "invalid_input");
    }
    const actor = await sessionRequisitionActor();
    const result = await createRequisition(actor, parsed.data);
    if (!result.ok) return fail(result.code);
    return {
      requisitionId: result.requisition.id,
      status: result.requisition.status,
      url: requisitionUrl(ctx.appOrigin, result.requisition.id),
    };
  },
});

const requisitionsRequestApproval = defineMcpTool({
  name: "requisitions_request_approval",
  title: "Send a requisition for approval",
  description:
    "Send a draft or rejected requisition to one approver: someone other than the requester who holds requisitions:approve and can see it (an owner or admin always can). The approver and workspace owners/admins are notified, and the requisition becomes pending_approval.",
  group: "jobs",
  scope: "jobs:write",
  permission: "requisitions:request",
  annotations: WRITE,
  input: z.object({
    requisitionId: requisitionIdField,
    approverId: z.string().min(1).describe("userId of the approver (not yourself)."),
  }),
  async run(input) {
    const result = await submitRequisition(await sessionRequisitionActor(), input.requisitionId, input.approverId);
    if (!result.ok) return fail(result.code);
    return {
      requisitionId: result.requisition.id,
      status: result.requisition.status,
      approvalId: result.approval.id,
      approverId: result.approval.approverId,
    };
  },
});

const requisitionsListMyApprovals = defineMcpTool({
  name: "requisitions_list_my_approvals",
  title: "List requisitions waiting for me",
  description:
    "Requisitions waiting for YOUR approval (oldest first): id, reference, title, who asked and when. Decide them with requisitions_decide.",
  group: "jobs",
  scope: "jobs:read",
  permission: "requisitions:approve",
  annotations: READ,
  input: z.object({}),
  async run(_input, ctx) {
    const rows = await listRequisitionApprovalsForMe(await sessionRequisitionActor());
    return {
      count: rows.length,
      approvals: rows.map((row) => ({
        requisitionId: row.requisitionId,
        reference: row.reference,
        title: row.title,
        requestedBy: { userId: row.requesterId, name: row.requesterName },
        requestedAt: row.requestedAt.toISOString(),
        url: requisitionUrl(ctx.appOrigin, row.requisitionId),
      })),
    };
  },
});

const requisitionsDecide = defineMcpTool({
  name: "requisitions_decide",
  title: "Approve or reject a requisition",
  description:
    "Approve or reject a requisition whose approval YOU were asked for (see requisitions_list_my_approvals). Rejecting needs a comment that tells the requester what to change. Approving lets a job be created from it in the dashboard. The requester is notified and the decision is kept in the approval history.",
  group: "jobs",
  scope: "jobs:write",
  permission: "requisitions:approve",
  annotations: { ...WRITE, destructiveHint: true },
  input: z.object({
    requisitionId: requisitionIdField,
    decision: z.enum(["approve", "reject"]).describe("approve or reject."),
    comment: z.string().max(2000).optional().describe("Required to reject."),
  }),
  async run(input) {
    const result = await decideRequisition(
      await sessionRequisitionActor(),
      input.requisitionId,
      input.decision === "approve" ? "approved" : "rejected",
      input.comment,
    );
    if (!result.ok) return fail(result.code);
    return { requisitionId: result.requisition.id, status: result.requisition.status };
  },
});

export const requisitionsTools: McpToolDefinition[] = [
  requisitionsList,
  requisitionsGet,
  requisitionsCreate,
  requisitionsRequestApproval,
  requisitionsListMyApprovals,
  requisitionsDecide,
];
