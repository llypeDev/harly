import { describe, expect, it } from "vitest";

import { BUILTIN_ROLE_PERMISSIONS, unrestrictedRoleScope, type RoleScope } from "@/features/workspaces/permissions";

import {
  canCancelRequisition,
  canCreateJobFromRequisition,
  canEditRequisition,
  canManageRequisition,
  canSubmitRequisition,
  isEligibleRequisitionApprover,
  REQUISITION_STATUSES,
  requisitionCreateSchema,
  requisitionPublishBlocked,
  requisitionReference,
  requisitionUpdateSchema,
  requisitionVisibleUnderScope,
} from "./shared";

const scope = (overrides: Partial<RoleScope> = {}): RoleScope => ({ ...unrestrictedRoleScope(), ...overrides });

describe("requisition state machine", () => {
  it("lets only drafts and rejected requisitions be edited or sent for approval", () => {
    const editable = REQUISITION_STATUSES.filter(canEditRequisition);
    expect(editable).toEqual(["draft", "rejected"]);
    expect(REQUISITION_STATUSES.filter(canSubmitRequisition)).toEqual(["draft", "rejected"]);
  });

  it("turns only approved requisitions into jobs", () => {
    expect(REQUISITION_STATUSES.filter(canCreateJobFromRequisition)).toEqual(["approved"]);
  });

  it("can cancel anything that is not already filled or cancelled", () => {
    expect(REQUISITION_STATUSES.filter(canCancelRequisition)).toEqual([
      "draft",
      "pending_approval",
      "approved",
      "rejected",
    ]);
  });

  it("lets the requester or an owner/admin manage a requisition", () => {
    const requisition = { requestedById: "u1" };
    expect(canManageRequisition({ userId: "u1", role: "recruiter" }, requisition)).toBe(true);
    expect(canManageRequisition({ userId: "u2", role: "admin" }, requisition)).toBe(true);
    expect(canManageRequisition({ userId: "u2", role: "owner" }, requisition)).toBe(true);
    expect(canManageRequisition({ userId: "u2", role: "recruiter" }, requisition)).toBe(false);
  });
});

describe("approver eligibility", () => {
  const requisition = { department: "Engineering", region: "EMEA", requestedById: "requester" };

  it("refuses the requester themselves, even when they could approve", () => {
    expect(
      isEligibleRequisitionApprover(
        { userId: "requester", permissions: BUILTIN_ROLE_PERMISSIONS.admin, scope: scope() },
        requisition,
      ),
    ).toBe(false);
  });

  it("needs requisitions:approve", () => {
    expect(
      isEligibleRequisitionApprover(
        { userId: "u", permissions: BUILTIN_ROLE_PERMISSIONS.recruiter, scope: scope() },
        requisition,
      ),
    ).toBe(false);
    expect(
      isEligibleRequisitionApprover(
        { userId: "u", permissions: BUILTIN_ROLE_PERMISSIONS.admin, scope: scope() },
        requisition,
      ),
    ).toBe(true);
  });

  it("needs the requisition inside the approver's role scope", () => {
    const approve = ["requisitions:view", "requisitions:approve"] as const;
    expect(
      isEligibleRequisitionApprover(
        { userId: "u", permissions: [...approve], scope: scope({ departments: ["engineering"] }) },
        requisition,
      ),
    ).toBe(true);
    expect(
      isEligibleRequisitionApprover(
        { userId: "u", permissions: [...approve], scope: scope({ departments: ["Sales"] }) },
        requisition,
      ),
    ).toBe(false);
    expect(
      isEligibleRequisitionApprover(
        { userId: "u", permissions: [...approve], scope: scope({ jobAccess: "assigned" }) },
        requisition,
      ),
    ).toBe(false);
  });
});

describe("requisition role scope", () => {
  it("shows everything to an unrestricted role and what they are part of to anyone", () => {
    expect(requisitionVisibleUnderScope(scope(), { department: null, region: null }, false)).toBe(true);
    expect(
      requisitionVisibleUnderScope(scope({ jobAccess: "assigned" }), { department: "Sales", region: null }, true),
    ).toBe(true);
  });

  it("matches departments and regions case-insensitively, and a missing value never matches a list", () => {
    const restricted = scope({ departments: ["Sales"], regions: ["EMEA"] });
    expect(requisitionVisibleUnderScope(restricted, { department: "sales", region: "emea" }, false)).toBe(true);
    expect(requisitionVisibleUnderScope(restricted, { department: "sales", region: null }, false)).toBe(false);
    expect(requisitionVisibleUnderScope(restricted, { department: null, region: "EMEA" }, false)).toBe(false);
  });
});

describe("publish gate", () => {
  it("does nothing while the workspace does not require requisitions", () => {
    expect(requisitionPublishBlocked({ required: false, publishedBefore: false, requisitionStatus: null })).toBe(false);
  });

  it("blocks a first publication without an approved requisition", () => {
    expect(requisitionPublishBlocked({ required: true, publishedBefore: false, requisitionStatus: null })).toBe(true);
    for (const status of ["draft", "pending_approval", "rejected", "cancelled"] as const) {
      expect(requisitionPublishBlocked({ required: true, publishedBefore: false, requisitionStatus: status })).toBe(true);
    }
    expect(requisitionPublishBlocked({ required: true, publishedBefore: false, requisitionStatus: "approved" })).toBe(false);
    expect(requisitionPublishBlocked({ required: true, publishedBefore: false, requisitionStatus: "filled" })).toBe(false);
  });

  it("never blocks reopening a job that was already published", () => {
    expect(requisitionPublishBlocked({ required: true, publishedBefore: true, requisitionStatus: null })).toBe(false);
  });
});

describe("requisition input", () => {
  it("fills defaults and normalizes blanks to null", () => {
    const parsed = requisitionCreateSchema.parse({
      title: "  Backend engineer ",
      department: "",
      currency: "eur",
      salaryMin: "50000",
      salaryMax: 70000,
      salaryPeriod: "",
      targetStartDate: "2027-02-01",
    });
    expect(parsed).toMatchObject({
      title: "Backend engineer",
      department: null,
      currency: "EUR",
      salaryMin: 50000,
      salaryMax: 70000,
      salaryPeriod: null,
      targetStartDate: "2027-02-01",
      employmentType: "full_time",
      workplaceType: "onsite",
      openings: 1,
      reason: "new_role",
    });
  });

  it("refuses a reversed salary range, a bad date and a short title", () => {
    expect(requisitionCreateSchema.safeParse({ title: "Role", salaryMin: 9, salaryMax: 1 }).success).toBe(false);
    expect(requisitionCreateSchema.safeParse({ title: "Role", targetStartDate: "01/02/2027" }).success).toBe(false);
    expect(requisitionCreateSchema.safeParse({ title: "AB" }).success).toBe(false);
  });

  it("leaves absent keys out of an update and keeps explicit clears", () => {
    const parsed = requisitionUpdateSchema.parse({ department: null, openings: 3 });
    expect(parsed).toEqual({ department: null, openings: 3 });
  });

  it("formats references", () => {
    expect(requisitionReference(7)).toBe("REQ-0007");
    expect(requisitionReference(12345)).toBe("REQ-12345");
  });
});
