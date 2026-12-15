import { z } from "zod";
import { defineContract } from "./core";
import { errorEnvelopeSchema, successEnvelopeSchema } from "./types";

const requisitionIdPath = z.object({ id: z.string().uuid() });

const statuses = ["draft", "pending_approval", "approved", "rejected", "cancelled", "filled"] as const;

const approvalSchema = z.object({
  id: z.string().uuid(),
  /** pending, approved, rejected or cancelled (withdrawn). */
  status: z.enum(["pending", "approved", "rejected", "cancelled"]),
  requesterId: z.string(),
  approverId: z.string(),
  /** Who ended the round: the approver, or whoever withdrew or cancelled it. */
  decidedById: z.string().nullable(),
  comment: z.string().nullable(),
  requestedAt: z.string(),
  decidedAt: z.string().nullable(),
});

const requisitionSchema = z.object({
  id: z.string().uuid(),
  /** Human reference, e.g. REQ-0007. */
  reference: z.string(),
  title: z.string(),
  department: z.string().nullable(),
  location: z.string().nullable(),
  region: z.string().nullable(),
  employmentType: z.enum(["full_time", "part_time", "contract", "internship"]),
  workplaceType: z.enum(["remote", "hybrid", "onsite"]),
  openings: z.number().int(),
  salaryMin: z.number().int().nullable(),
  salaryMax: z.number().int().nullable(),
  currency: z.string().nullable(),
  salaryPeriod: z.string().nullable(),
  /** YYYY-MM-DD. */
  targetStartDate: z.string().nullable(),
  reason: z.enum(["new_role", "replacement", "growth", "other"]),
  justification: z.string().nullable(),
  hiringManagerId: z.string().nullable(),
  requestedById: z.string(),
  status: z.enum(statuses),
  /** The approver of the pending round, if any. */
  approverId: z.string().nullable(),
  /** The live job created from this requisition, if any. */
  jobId: z.string().uuid().nullable(),
  decidedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** Every approval round, oldest first: the record of who approved what. */
  approvals: z.array(approvalSchema),
});

const fields = {
  title: z.string().min(3).max(200),
  department: z.string().max(120).nullable(),
  location: z.string().max(200).nullable(),
  region: z.string().max(120).nullable(),
  employmentType: z.enum(["full_time", "part_time", "contract", "internship"]),
  workplaceType: z.enum(["remote", "hybrid", "onsite"]),
  openings: z.number().int().min(1).max(500),
  salaryMin: z.number().int().min(0).nullable(),
  salaryMax: z.number().int().min(0).nullable(),
  currency: z.string().length(3).nullable(),
  salaryPeriod: z.enum(["annual", "monthly", "hourly"]).nullable(),
  targetStartDate: z.string().nullable().describe("YYYY-MM-DD"),
  reason: z.enum(["new_role", "replacement", "growth", "other"]),
  justification: z.string().max(4000).nullable(),
  hiringManagerId: z.string().nullable().describe("User id of an active member."),
};

const createBody = z.object(fields).partial().required({ title: true });
const updateBody = z.object(fields).partial();
const approvalBody = z.object({
  approverId: z.string().min(1).describe("User id of an active member who holds requisitions:approve."),
});
const decisionBody = z.object({
  decision: z.enum(["approve", "reject"]),
  comment: z.string().max(2000).optional().describe("Required to reject."),
});

const listQuery = z.object({
  status: z.enum(statuses).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  cursor: z.string().optional(),
});

const errors = {
  401: errorEnvelopeSchema,
  403: errorEnvelopeSchema,
  404: errorEnvelopeSchema,
  409: errorEnvelopeSchema,
  422: errorEnvelopeSchema,
};

export const listRequisitionsContract = defineContract({
  method: "GET",
  path: "/api/v1/requisitions",
  operationId: "listRequisitions",
  summary: "List requisitions",
  description:
    "Requisitions the key's creator can see, most recently updated first. A member limited to some departments or regions sees those, plus the requisitions they asked for, manage as hiring manager or were asked to approve.",
  tags: ["Requisitions"],
  auth: { scopes: ["requisitions:read"], keyTypes: ["secret"] },
  access: { records: "none" },
  parameters: { query: listQuery },
  responses: {
    200: successEnvelopeSchema(z.array(requisitionSchema.omit({ approvals: true }))),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
  },
});

export const createRequisitionContract = defineContract({
  method: "POST",
  path: "/api/v1/requisitions",
  operationId: "createRequisition",
  summary: "Create a requisition",
  description:
    "Create a draft requisition (a request to open headcount), requested by the key's creator. Send it for approval with `POST /requisitions/{id}/approval`.",
  tags: ["Requisitions"],
  auth: { scopes: ["requisitions:write"], keyTypes: ["secret"] },
  access: { records: "none" },
  idempotent: true,
  requestBody: createBody,
  responses: { 201: successEnvelopeSchema(requisitionSchema), ...errors },
});

export const getRequisitionContract = defineContract({
  method: "GET",
  path: "/api/v1/requisitions/{id}",
  operationId: "getRequisition",
  summary: "Get a requisition",
  description: "One requisition with its full approval history.",
  tags: ["Requisitions"],
  auth: { scopes: ["requisitions:read"], keyTypes: ["secret"] },
  access: { records: "none" },
  parameters: { path: requisitionIdPath },
  responses: {
    200: successEnvelopeSchema(requisitionSchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
  },
});

export const updateRequisitionContract = defineContract({
  method: "PATCH",
  path: "/api/v1/requisitions/{id}",
  operationId: "updateRequisition",
  summary: "Update a requisition",
  description:
    "Change a draft or rejected requisition. Only the keys sent change; `null` clears a field. Only the requester or an owner/admin may change it.",
  tags: ["Requisitions"],
  auth: { scopes: ["requisitions:write"], keyTypes: ["secret"] },
  access: { records: "none" },
  idempotent: true,
  parameters: { path: requisitionIdPath },
  requestBody: updateBody,
  responses: { 200: successEnvelopeSchema(requisitionSchema), ...errors },
});

export const requestRequisitionApprovalContract = defineContract({
  method: "POST",
  path: "/api/v1/requisitions/{id}/approval",
  operationId: "requestRequisitionApproval",
  summary: "Send a requisition for approval",
  description:
    "Send a draft or rejected requisition to one approver: an active member, other than the requester, who holds `requisitions:approve` and can see it. The requisition becomes `pending_approval`.",
  tags: ["Requisitions"],
  auth: { scopes: ["requisitions:write"], keyTypes: ["secret"] },
  access: { records: "none" },
  idempotent: true,
  parameters: { path: requisitionIdPath },
  requestBody: approvalBody,
  responses: { 200: successEnvelopeSchema(requisitionSchema), ...errors },
});

export const withdrawRequisitionApprovalContract = defineContract({
  method: "DELETE",
  path: "/api/v1/requisitions/{id}/approval",
  operationId: "withdrawRequisitionApproval",
  summary: "Withdraw an approval request",
  description: "Take the pending approval request back. The requisition returns to `draft`.",
  tags: ["Requisitions"],
  auth: { scopes: ["requisitions:write"], keyTypes: ["secret"] },
  access: { records: "none" },
  parameters: { path: requisitionIdPath },
  responses: { 200: successEnvelopeSchema(requisitionSchema), ...errors },
});

export const decideRequisitionApprovalContract = defineContract({
  method: "POST",
  path: "/api/v1/requisitions/{id}/approval/decision",
  operationId: "decideRequisitionApproval",
  summary: "Approve or reject a requisition",
  description:
    "Decide the pending approval request. The key's creator must be the assigned approver and hold `requisitions:approve`. Rejecting needs a comment.",
  tags: ["Requisitions"],
  auth: { scopes: ["requisitions:approve"], keyTypes: ["secret"] },
  access: { records: "none" },
  idempotent: true,
  parameters: { path: requisitionIdPath },
  requestBody: decisionBody,
  responses: { 200: successEnvelopeSchema(requisitionSchema), ...errors },
});

export const cancelRequisitionContract = defineContract({
  method: "POST",
  path: "/api/v1/requisitions/{id}/cancel",
  operationId: "cancelRequisition",
  summary: "Cancel a requisition",
  description:
    "Call a requisition off; a pending approval request is cancelled with it. Refused once a job exists for it or when it is already filled or cancelled.",
  tags: ["Requisitions"],
  auth: { scopes: ["requisitions:write"], keyTypes: ["secret"] },
  access: { records: "none" },
  idempotent: true,
  parameters: { path: requisitionIdPath },
  responses: { 200: successEnvelopeSchema(requisitionSchema), ...errors },
});

export const requisitionsContracts = [
  listRequisitionsContract,
  createRequisitionContract,
  getRequisitionContract,
  updateRequisitionContract,
  requestRequisitionApprovalContract,
  withdrawRequisitionApprovalContract,
  decideRequisitionApprovalContract,
  cancelRequisitionContract,
] as const;
