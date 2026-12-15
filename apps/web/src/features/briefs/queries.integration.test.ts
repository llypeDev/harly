import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { eq } from "drizzle-orm";

import { applications, db, interviewFeedbackRequests, tasks } from "@harly/db";

import type { WorkspaceSearchActor } from "@/features/search/scope";
import { RECRUITER_PERMISSIONS, createAuthorizationFixture, type AuthorizationFixture } from "@/test-support/authorization-fixture";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);

import { loadBriefFacts } from "./queries";
import { buildBrief } from "./rules";

const DAY = 86_400_000;

describe.skipIf(!runPipelineIntegration)("brief queries: permission and scope (database)", () => {
  let fx: AuthorizationFixture;
  const now = new Date();
  const dayKey = now.toISOString().slice(0, 10);

  function actor(key: "scoped" | "full" | "none"): WorkspaceSearchActor {
    return {
      workspaceId: fx.workspaceId,
      userId: fx.users[key],
      permissions: key === "none" ? ["jobs:view"] : [...RECRUITER_PERMISSIONS, "candidates:edit", "collab:write", "tasks:write"],
      scope:
        key === "scoped"
          ? { jobAccess: "assigned", departments: [], regions: [] }
          : { jobAccess: "all", departments: [], regions: [] },
    };
  }

  beforeAll(async () => {
    fx = await createAuthorizationFixture();
    // Overdue feedback the full user owes on both of candidate AB's applications.
    await db.insert(interviewFeedbackRequests).values([
      {
        workspaceId: fx.workspaceId,
        applicationId: fx.applicationAB.onA,
        userId: fx.users.full,
        requestedById: fx.users.scoped,
        dueAt: new Date(now.getTime() - 2 * DAY),
      },
      {
        workspaceId: fx.workspaceId,
        applicationId: fx.applicationAB.onB,
        userId: fx.users.full,
        requestedById: fx.users.scoped,
        dueAt: new Date(now.getTime() - 2 * DAY),
      },
    ]);
    // The scoped user owns the job B application they cannot see.
    await db.update(applications).set({ ownerId: fx.users.scoped }).where(eq(applications.id, fx.applicationAB.onB));
    await db.insert(tasks).values({
      workspaceId: fx.workspaceId,
      title: "Overdue brief task",
      ownerId: fx.users.scoped,
      createdById: fx.users.scoped,
      status: "pending",
      dueDate: new Date(now.getTime() - DAY),
    });
  });

  afterAll(async () => {
    await fx?.cleanup();
  });

  it("lists unowned applications only on the member's own jobs, inside their scope", async () => {
    const facts = await loadBriefFacts(actor("scoped"), { now, dayKey });
    const ids = facts.unowned?.items.map((row) => row.applicationId) ?? [];
    expect(ids).toContain(fx.applicationAB.onA);
    expect(ids).not.toContain(fx.applicationAB.onB);
  });

  it("lists feedback others owe only on records the member can see", async () => {
    const facts = await loadBriefFacts(actor("scoped"), { now, dayKey });
    const applicationIds = facts.feedbackOwed?.items.map((row) => row.applicationId) ?? [];
    expect(applicationIds).toContain(fx.applicationAB.onA);
    // Owned by the scoped user, but on a job outside their scope.
    expect(applicationIds).not.toContain(fx.applicationAB.onB);
  });

  it("lists the feedback a member owes as theirs, not as owed by others", async () => {
    const facts = await loadBriefFacts(actor("full"), { now, dayKey });
    expect(facts.feedbackIOwe?.total).toBe(2);
    expect(facts.feedbackOwed?.items.some((row) => row.reviewerName && row.applicationId === fx.applicationAB.onA)).toBe(false);
  });

  it("includes the member's overdue tasks and builds a brief", async () => {
    const facts = await loadBriefFacts(actor("scoped"), { now, dayKey });
    expect(facts.tasks?.items.map((row) => row.title)).toContain("Overdue brief task");
    const brief = buildBrief(facts);
    expect(brief.totalItems).toBeGreaterThan(0);
  });

  it("loads nothing the member has no permission to read", async () => {
    const facts = await loadBriefFacts(actor("none"), { now, dayKey });
    expect(facts.noMovement).toBeNull();
    expect(facts.unowned).toBeNull();
    expect(facts.feedbackOwed).toBeNull();
    expect(facts.tasks).toBeNull();
    expect(buildBrief(facts).totalItems).toBe(0);
  });
});
