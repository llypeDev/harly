import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";

import {
  applications,
  auditLogs,
  candidateImportRows,
  candidateImports,
  candidates,
  db,
  member,
} from "@harly/db";

import { addMember, removeUsers } from "@/test-support/member-fixture";
import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

vi.mock("server-only", () => ({}));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(),
  getWorkspaceContextOrNull: vi.fn(async () => null),
}));

import {
  ABANDONED_AFTER_MS,
  cancelImport,
  getImportView,
  processImportBatch,
  resolveImportActor,
  runCandidateImportWorker,
  setImportDecisions,
  setImportUpdateExisting,
  stageCandidateImport,
  startImport,
} from "./service";

function row(rowNumber: number, values: Record<string, string>) {
  return { rowNumber, values };
}

describe.skipIf(!runPipelineIntegration)("candidate imports (database)", () => {
  let fx: PipelineFixture;
  let admin: string;
  const users: string[] = [];

  beforeAll(async () => {
    fx = await createPipelineFixture();
    admin = await addMember(fx.workspaceId, "admin", "importer");
    users.push(admin);
  });

  afterAll(async () => {
    await fx?.cleanup();
    await removeUsers(users);
  });

  async function actor() {
    const resolved = await resolveImportActor(fx.workspaceId, admin, fx.jobId);
    if (!resolved) throw new Error("importer has no access");
    return resolved;
  }

  async function runOf(importId: string) {
    const [run] = await db.select().from(candidateImports).where(eq(candidateImports.id, importId));
    return run!;
  }

  it("stages, previews, merges a duplicate, resumes after an interruption and purges", async () => {
    const tag = randomUUID().slice(0, 6);
    const [existing] = await db
      .insert(candidates)
      .values({
        workspaceId: fx.workspaceId,
        firstName: "Ada",
        lastName: "Lovelace",
        email: `ada-${tag}@example.test`,
        location: "London",
      })
      .returning({ id: candidates.id });

    const staged = await stageCandidateImport({
      actor: await actor(),
      jobId: fx.jobId,
      source: "greenhouse",
      rows: [
        row(2, { firstName: "Ada", lastName: "Lovelace", email: `ada-${tag}@example.test`, phone: "+44 20 7946 0001", location: "Cambridge" }),
        row(3, { firstName: "Grace", lastName: "Hopper", email: `grace-${tag}@example.test` }),
        row(4, { firstName: "Grace", lastName: "Hopper", email: `GRACE-${tag}@example.test` }),
        row(5, { firstName: "", lastName: "Missing", email: `missing-${tag}@example.test` }),
        row(6, { firstName: "Alan", lastName: "Turing", email: `alan-${tag}@example.test` }),
      ],
      skippedAtSource: 1,
    });
    expect(staged.ok).toBe(true);
    if (!staged.ok) return;
    const importId = staged.importId;

    // Nothing touched candidates or applications yet.
    const before = await db
      .select({ id: applications.id })
      .from(applications)
      .where(eq(applications.jobId, fx.jobId));
    expect(before).toHaveLength(0);

    const view = await getImportView({ workspaceId: fx.workspaceId, userId: admin, importId, filter: "all" });
    expect(view?.run.plan).toMatchObject({ create: 2, merge: 1, skip: 2, strong: 1, problems: 2 });
    expect(view?.rows.find((r) => r.rowNumber === 2)).toMatchObject({
      decision: "merge",
      allowed: ["merge", "skip"],
      match: { candidateId: existing!.id, exactEmail: true },
    });
    expect(view?.rows.find((r) => r.rowNumber === 4)?.issue).toBe("duplicateInFile");

    // Only the importer sees their import.
    expect(await getImportView({ workspaceId: fx.workspaceId, userId: fx.userId, importId })).toBeNull();

    // A decision that breaks a rule is ignored: an exact-email row cannot create.
    const refused = await setImportDecisions({
      workspaceId: fx.workspaceId,
      userId: admin,
      importId,
      decision: "create",
      rowIds: [view!.rows.find((r) => r.rowNumber === 2)!.id],
    });
    expect(refused).toEqual({ ok: true, updated: 0 });
    await setImportDecisions({
      workspaceId: fx.workspaceId,
      userId: admin,
      importId,
      decision: "skip",
      rowIds: [view!.rows.find((r) => r.rowNumber === 6)!.id],
    });
    await setImportUpdateExisting({ workspaceId: fx.workspaceId, userId: admin, importId, updateExisting: false });

    expect(await startImport({ workspaceId: fx.workspaceId, userId: admin, importId })).toEqual({ ok: true });

    // One row, then an "interruption": the lease is left behind by a dead process.
    const first = await processImportBatch({ importId, maxRows: 1 });
    expect(first).toMatchObject({ claimed: true, status: "running", processedNow: 1 });
    await db
      .update(candidateImports)
      .set({ lockedAt: new Date(Date.now() - 10 * 60_000), lockedBy: "dead", updatedAt: new Date(Date.now() - 60_000) })
      .where(eq(candidateImports.id, importId));

    const worker = await runCandidateImportWorker({ workerId: "test-worker", timeBudgetMs: 20_000 });
    expect(worker.completed).toBeGreaterThanOrEqual(1);

    const done = await runOf(importId);
    expect(done).toMatchObject({
      status: "completed",
      createdCount: 1,
      mergedCount: 1,
      skippedCount: 3,
      failedCount: 0,
      processedRows: 5,
    });
    expect(done.purgedAt).not.toBeNull();

    // The merge filled the empty phone and kept the existing location.
    const [merged] = await db.select().from(candidates).where(eq(candidates.id, existing!.id));
    expect(merged).toMatchObject({ phone: "+44 20 7946 0001", location: "London" });
    const sources = await db
      .select({ source: applications.source })
      .from(applications)
      .where(eq(applications.jobId, fx.jobId));
    expect(sources.map((s) => s.source)).toEqual(["greenhouse_import", "greenhouse_import"]);

    // No imported value survives: only problem rows remain, without payload.
    const left = await db.select().from(candidateImportRows).where(eq(candidateImportRows.importId, importId));
    expect(left.map((r) => r.rowNumber).sort()).toEqual([4, 5]);
    expect(left.every((r) => r.payload === null)).toBe(true);

    const audit = await db
      .select({ action: auditLogs.action, metadata: auditLogs.metadata })
      .from(auditLogs)
      .where(and(eq(auditLogs.workspaceId, fx.workspaceId), eq(auditLogs.resourceId, importId)));
    expect(audit.map((a) => a.action).sort()).toEqual(["candidate_import.completed", "candidate_import.started"]);
    expect(JSON.stringify(audit)).not.toContain(tag);
  });

  it("fails a running import whose creator lost access, and expires an abandoned one", async () => {
    const tag = randomUUID().slice(0, 6);
    const staged = await stageCandidateImport({
      actor: await actor(),
      jobId: fx.jobId,
      source: "csv",
      rows: [row(2, { firstName: "Katherine", lastName: "Johnson", email: `kj-${tag}@example.test` })],
    });
    if (!staged.ok) throw new Error("not staged");
    await startImport({ workspaceId: fx.workspaceId, userId: admin, importId: staged.importId });
    await db.update(member).set({ role: "viewer" }).where(eq(member.userId, admin));
    try {
      const result = await processImportBatch({ importId: staged.importId });
      expect(result.status).toBe("failed");
      expect((await runOf(staged.importId)).failureCode).toBe("creatorLostAccess");
    } finally {
      await db.update(member).set({ role: "admin" }).where(eq(member.userId, admin));
    }

    const abandoned = await stageCandidateImport({
      actor: await actor(),
      jobId: fx.jobId,
      source: "csv",
      rows: [row(2, { firstName: "Mary", lastName: "Jackson", email: `mj-${tag}@example.test` })],
    });
    if (!abandoned.ok) throw new Error("not staged");
    await db
      .update(candidateImports)
      .set({ updatedAt: new Date(Date.now() - ABANDONED_AFTER_MS - 60_000) })
      .where(eq(candidateImports.id, abandoned.importId));
    await runCandidateImportWorker({ workerId: "test-worker", timeBudgetMs: 5_000 });
    expect((await runOf(abandoned.importId)).status).toBe("expired");
    const rows = await db
      .select()
      .from(candidateImportRows)
      .where(eq(candidateImportRows.importId, abandoned.importId));
    expect(rows).toHaveLength(0);

    const cancelled = await stageCandidateImport({
      actor: await actor(),
      jobId: fx.jobId,
      source: "csv",
      rows: [row(2, { firstName: "Dorothy", lastName: "Vaughan", email: `dv-${tag}@example.test` })],
    });
    if (!cancelled.ok) throw new Error("not staged");
    expect(await cancelImport({ workspaceId: fx.workspaceId, userId: admin, importId: cancelled.importId })).toEqual({
      ok: true,
    });
    expect((await runOf(cancelled.importId)).status).toBe("cancelled");
  });
});
