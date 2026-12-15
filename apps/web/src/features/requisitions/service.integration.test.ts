import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";

import {
  db,
  jobRequisitionApprovals,
  jobRequisitions,
  jobs,
  member,
  notifications,
  user,
  workspaceSettings,
} from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

/**
 * Requisitions against a real Postgres: numbering, the approval round record,
 * the refusals, the publish gate and filling through the job lifecycle.
 */
const webhook = vi.hoisted(() => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
vi.mock("@/server/webhooks/emit", () => webhook);
vi.mock("@/lib/audit-log", () => ({ logAuditEvent: vi.fn(async () => undefined) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { changeJobStatus } from "@/features/jobs/lifecycle";

import {
  cancelRequisition,
  createRequisition,
  decideRequisition,
  getRequisition,
  listRequisitions,
  memberRequisitionActor,
  submitRequisition,
  updateRequisition,
  withdrawRequisitionApproval,
  type RequisitionActor,
} from "./service";
import { requisitionCreateSchema } from "./shared";

describe.skipIf(!runPipelineIntegration)("requisitions (database)", () => {
  let fx: PipelineFixture;
  const tag = randomUUID().slice(0, 8);
  const users = {
    admin: `admin-${tag}`,
    recruiter: `recruiter-${tag}`,
    viewer: `viewer-${tag}`,
  };
  const actors: Record<keyof typeof users, RequisitionActor> = {} as never;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    const roles: Array<[keyof typeof users, string]> = [
      ["admin", "admin"],
      ["recruiter", "recruiter"],
      ["viewer", "viewer"],
    ];
    for (const [key, role] of roles) {
      const id = users[key];
      await db.insert(user).values({ id, name: id, email: `${id}@example.test`, createdAt: new Date(), updatedAt: new Date() });
      await db.insert(member).values({
        id: `member-${id}`,
        organizationId: fx.workspaceId,
        userId: id,
        role,
        status: "active",
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      actors[key] = (await memberRequisitionActor(fx.workspaceId, id))!;
    }
  });
  afterAll(async () => {
    await db.delete(jobRequisitions).where(eq(jobRequisitions.workspaceId, fx.workspaceId));
    await fx?.cleanup();
    for (const id of Object.values(users)) await db.delete(user).where(eq(user.id, id));
  });
  beforeEach(() => webhook.emitWebhookEvent.mockClear());

  const input = (title: string) => requisitionCreateSchema.parse({ title, department: "Engineering", openings: 2 });

  it("numbers requisitions per workspace and refuses roles without requisitions:request", async () => {
    const first = await createRequisition(actors.recruiter, input("Backend engineer"));
    const second = await createRequisition(actors.recruiter, input("Frontend engineer"));
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.requisition.number).toBe(first.requisition.number + 1);
    expect(webhook.emitWebhookEvent).toHaveBeenCalledWith(
      fx.workspaceId,
      "requisition.created",
      expect.objectContaining({ requisition: expect.objectContaining({ id: first.requisition.id }) }),
      expect.anything(),
    );

    const refused = await createRequisition(actors.viewer, input("Not allowed"));
    expect(refused).toEqual({ ok: false, code: "notPermitted" });
  });

  it("records every approval round: request, refusals, rejection, resubmission, approval", async () => {
    const created = await createRequisition(actors.recruiter, input("Data analyst"));
    if (!created.ok) throw new Error(created.code);
    const id = created.requisition.id;

    expect(await submitRequisition(actors.recruiter, id, users.recruiter)).toEqual({ ok: false, code: "approverIsRequester" });
    expect(await submitRequisition(actors.recruiter, id, users.viewer)).toEqual({ ok: false, code: "approverNotEligible" });

    const sent = await submitRequisition(actors.recruiter, id, users.admin);
    expect(sent.ok).toBe(true);
    const [notice] = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, users.admin), eq(notifications.type, "requisition.approval_requested")));
    expect(notice).toBeDefined();

    expect(await updateRequisition(actors.recruiter, id, { openings: 3 })).toEqual({ ok: false, code: "requisitionNotEditable" });
    expect(await decideRequisition(actors.admin, id, "rejected")).toEqual({ ok: false, code: "commentRequired" });

    const rejected = await decideRequisition(actors.admin, id, "rejected", "Budget is frozen until Q2.");
    expect(rejected.ok && rejected.requisition.status).toBe("rejected");

    expect((await updateRequisition(actors.recruiter, id, { openings: 1 })).ok).toBe(true);
    expect((await submitRequisition(actors.recruiter, id, users.admin)).ok).toBe(true);
    const approved = await decideRequisition(actors.admin, id, "approved");
    expect(approved.ok && approved.requisition.status).toBe("approved");
    expect(await decideRequisition(actors.admin, id, "approved")).toEqual({ ok: false, code: "approvalNotFound" });

    const detail = await getRequisition(actors.viewer, id);
    if (!detail.ok) throw new Error(detail.code);
    expect(detail.detail.rounds.map((round) => [round.status, round.decidedBy?.id ?? null, round.comment])).toEqual([
      ["rejected", users.admin, "Budget is frozen until Q2."],
      ["approved", users.admin, null],
    ]);
  });

  it("withdraws a pending round back to draft and cancels requisitions", async () => {
    const created = await createRequisition(actors.recruiter, input("Designer"));
    if (!created.ok) throw new Error(created.code);
    const id = created.requisition.id;
    await submitRequisition(actors.recruiter, id, users.admin);
    const withdrawn = await withdrawRequisitionApproval(actors.recruiter, id);
    expect(withdrawn.ok && withdrawn.requisition.status).toBe("draft");
    const rounds = await db.select().from(jobRequisitionApprovals).where(eq(jobRequisitionApprovals.requisitionId, id));
    expect(rounds.map((round) => [round.status, round.decidedById])).toEqual([["cancelled", users.recruiter]]);

    const cancelled = await cancelRequisition(actors.recruiter, id);
    expect(cancelled.ok && cancelled.requisition.status).toBe("cancelled");
    expect(await cancelRequisition(actors.recruiter, id)).toEqual({ ok: false, code: "requisitionNotCancellable" });
  });

  it("gates a job's first publication on an approved requisition and fills it when the job is filled", async () => {
    await db
      .insert(workspaceSettings)
      .values({ organizationId: fx.workspaceId, requireRequisitionToPublish: true })
      .onConflictDoUpdate({ target: workspaceSettings.organizationId, set: { requireRequisitionToPublish: true } });

    const { jobId } = await fx.addJob();
    await db.update(jobs).set({ status: "draft", publishedAt: null }).where(eq(jobs.id, jobId));
    const actor = { userId: users.admin, email: null };
    const blocked = await changeJobStatus({ workspaceId: fx.workspaceId, jobId, status: "open", actor, source: "dashboard" });
    expect(blocked).toEqual({ ok: false, code: "requisitionRequired" });

    const created = await createRequisition(actors.recruiter, input("Support lead"));
    if (!created.ok) throw new Error(created.code);
    await submitRequisition(actors.recruiter, created.requisition.id, users.admin);
    await decideRequisition(actors.admin, created.requisition.id, "approved");
    await db.update(jobs).set({ requisitionId: created.requisition.id }).where(eq(jobs.id, jobId));

    const opened = await changeJobStatus({ workspaceId: fx.workspaceId, jobId, status: "open", actor, source: "dashboard" });
    expect(opened.ok).toBe(true);
    const closed = await changeJobStatus({
      workspaceId: fx.workspaceId,
      jobId,
      status: "closed",
      closedReason: "filled",
      actor,
      source: "dashboard",
    });
    expect(closed.ok).toBe(true);
    const [row] = await db.select().from(jobRequisitions).where(eq(jobRequisitions.id, created.requisition.id));
    expect(row?.status).toBe("filled");

    const listed = await listRequisitions(actors.viewer, { status: "filled" });
    expect(listed.ok && listed.items.map((item) => item.id)).toContain(created.requisition.id);
  });
});
