import "server-only";

import { ApiError } from "@harly/api";

import { resolveWorkspaceActorUserId } from "@/server/api/actor";

import {
  getRequisition,
  memberRequisitionActor,
  serializeRequisitionDetail,
  type RequisitionActor,
} from "./service";
import type { RequisitionFailureCode } from "./shared";

/**
 * REST glue for requisitions: the key acts as its creator (or a workspace
 * owner when the creator left), with that member's current permissions and
 * role scope. Failure codes become the API errors clients already know.
 */
export async function requisitionActorForKey(auth: {
  workspaceId: string;
  createdById?: string | null;
}): Promise<RequisitionActor> {
  const userId = await resolveWorkspaceActorUserId(auth.workspaceId, auth.createdById);
  if (!userId) throw ApiError.unprocessable("Workspace has no owner to attribute this to.");
  const actor = await memberRequisitionActor(auth.workspaceId, userId);
  if (!actor) throw ApiError.forbidden("The member who created this key is no longer active.");
  return actor;
}

const MESSAGES: Record<RequisitionFailureCode, string> = {
  requisitionNotFound: "Requisition not found.",
  notPermitted: "The member who created this key does not hold the permission this needs.",
  invalidInput: "Validation failed.",
  requisitionNotEditable: "Only a draft or rejected requisition can be changed.",
  requisitionNotSubmittable: "Only a draft or rejected requisition can be sent for approval.",
  requisitionNotCancellable: "The requisition is already filled or cancelled.",
  requisitionNotApproved: "Only an approved requisition can become a job.",
  requisitionHasJob: "A job already exists for this requisition.",
  approverIsRequester: "The approver must be someone other than the requester.",
  approverNotEligible: "The approver must be an active member who holds requisitions:approve and can see this requisition.",
  hiringManagerNotEligible: "The hiring manager must be an active member of the workspace.",
  approvalNotFound: "The requisition has no pending approval request.",
  approvalAlreadyDecided: "The approval request was already decided.",
  notAssignedApprover: "Only the assigned approver can decide this request.",
  approvalNotAllowed: "Only the requester or an owner/admin can do this.",
  commentRequired: "A comment is required to reject.",
  createScopeRegions: "The key's creator is limited to some regions; set one of them as the region.",
  createScopeDepartment: "The key's creator is limited to some departments; set one of them as the department.",
};

export function requisitionApiError(code: RequisitionFailureCode): ApiError {
  const message = MESSAGES[code];
  switch (code) {
    case "requisitionNotFound":
    case "approvalNotFound":
      return ApiError.notFound(message);
    case "notPermitted":
    case "notAssignedApprover":
    case "approvalNotAllowed":
    case "createScopeRegions":
    case "createScopeDepartment":
      return ApiError.forbidden(message);
    case "requisitionNotEditable":
    case "requisitionNotSubmittable":
    case "requisitionNotCancellable":
    case "requisitionNotApproved":
    case "requisitionHasJob":
    case "approvalAlreadyDecided":
      return ApiError.conflict(message);
    default:
      return ApiError.unprocessable(message);
  }
}

/** The full API shape of one requisition, as the actor may see it. */
export async function requisitionPayload(actor: RequisitionActor, id: string) {
  const result = await getRequisition(actor, id);
  if (!result.ok) throw requisitionApiError(result.code);
  return serializeRequisitionDetail(result.detail);
}
