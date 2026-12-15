import { beforeEach, describe, expect, it, vi } from "vitest";

// The import actions are thin: they check the session's permission on the
// job, then hand over to the import service (covered against a real database
// in service.integration.test.ts). These tests pin the checks themselves.

const mocks = vi.hoisted(() => ({
  requirePermission: vi.fn(),
  requireJobPermission: vi.fn(),
  resolveImportActor: vi.fn(),
  stageCandidateImport: vi.fn(),
  processImportBatch: vi.fn(),
  getImportView: vi.fn(),
  fetchGreenhouse: vi.fn(),
  demo: false,
  ownRun: [] as unknown[],
}));

vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@harly/config", () => ({ isDemoMode: () => mocks.demo }));
vi.mock("@harly/db", () => {
  const query: Record<string, unknown> = {};
  query.from = () => query;
  query.where = () => query;
  query.limit = async () => mocks.ownRun;
  return {
    db: { select: () => query },
    candidateImports: { id: "id", jobId: "jobId", workspaceId: "workspaceId", createdById: "createdById" },
  };
});
vi.mock("@/features/workspaces/permissions-server", () => ({
  requirePermission: mocks.requirePermission,
  requireJobPermission: mocks.requireJobPermission,
}));
vi.mock("./service", () => ({
  resolveImportActor: mocks.resolveImportActor,
  stageCandidateImport: mocks.stageCandidateImport,
  processImportBatch: mocks.processImportBatch,
  getImportView: mocks.getImportView,
  listUnfinishedImports: vi.fn(async () => []),
  setImportDecisions: vi.fn(),
  setImportUpdateExisting: vi.fn(),
  startImport: vi.fn(),
  cancelImport: vi.fn(),
}));
vi.mock("./greenhouse", () => ({
  fetchGreenhouseCandidateImportRows: mocks.fetchGreenhouse,
  GreenhouseImportError: class extends Error {},
}));

import {
  continueCandidateImportAction,
  stageCsvImportAction,
  stageGreenhouseImportAction,
} from "./actions";

const JOB_ID = "11111111-1111-4111-8111-111111111111";
const IMPORT_ID = "22222222-2222-4222-8222-222222222222";
const CONTEXT = { user: { id: "user-1" }, organization: { id: "ws-1" } };
const ACTOR = { workspaceId: "ws-1", userId: "user-1", permissions: ["candidates:edit"], scope: {} };
const ROW = { rowNumber: 2, values: { firstName: "Ada", lastName: "Lovelace", email: "ada@example.test" } };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.demo = false;
  mocks.ownRun = [];
  mocks.requirePermission.mockResolvedValue(CONTEXT);
  mocks.requireJobPermission.mockResolvedValue(CONTEXT);
  mocks.resolveImportActor.mockResolvedValue(ACTOR);
  mocks.stageCandidateImport.mockResolvedValue({ ok: true, importId: IMPORT_ID });
});

describe("stageCsvImportAction", () => {
  it("stages the rows for the session user as importer", async () => {
    const result = await stageCsvImportAction({ jobId: JOB_ID, fileName: "people.csv", rows: [ROW] });
    expect(result).toEqual({ success: true, importId: IMPORT_ID });
    expect(mocks.requireJobPermission).toHaveBeenCalledWith("candidates:edit", JOB_ID);
    expect(mocks.stageCandidateImport).toHaveBeenCalledWith(
      expect.objectContaining({ actor: ACTOR, jobId: JOB_ID, source: "csv", fileName: "people.csv" }),
    );
  });

  it("refuses without candidates:edit on the job", async () => {
    mocks.requireJobPermission.mockRejectedValue(new Error("You are not assigned to this job."));
    const result = await stageCsvImportAction({ jobId: JOB_ID, rows: [ROW] });
    expect(result.success).toBe(false);
    expect(mocks.stageCandidateImport).not.toHaveBeenCalled();
  });

  it("refuses more than 500 rows and an empty file", async () => {
    const many = Array.from({ length: 501 }, (_, index) => ({ ...ROW, rowNumber: index + 2 }));
    expect((await stageCsvImportAction({ jobId: JOB_ID, rows: many })).success).toBe(false);
    expect((await stageCsvImportAction({ jobId: JOB_ID, rows: [] })).success).toBe(false);
    expect(mocks.stageCandidateImport).not.toHaveBeenCalled();
  });

  it("reports a closed job", async () => {
    mocks.stageCandidateImport.mockResolvedValue({ ok: false, code: "jobNotOpen" });
    const result = await stageCsvImportAction({ jobId: JOB_ID, rows: [ROW] });
    expect(result.success).toBe(false);
  });
});

describe("stageGreenhouseImportAction", () => {
  it("fetches with the key for this request only and stages the rows with what the provider skipped", async () => {
    mocks.fetchGreenhouse.mockResolvedValue({ rows: [ROW], skipped: 3 });
    const result = await stageGreenhouseImportAction({ jobId: JOB_ID, apiKey: " key " });
    expect(result).toEqual({ success: true, importId: IMPORT_ID });
    expect(mocks.fetchGreenhouse).toHaveBeenCalledWith("key");
    const staged = mocks.stageCandidateImport.mock.calls[0]![0];
    expect(staged).toMatchObject({ source: "greenhouse", skippedAtSource: 3 });
    expect(JSON.stringify(staged)).not.toContain("key\"");
  });

  it("makes no outbound call in the demo or without permission", async () => {
    mocks.demo = true;
    expect((await stageGreenhouseImportAction({ jobId: JOB_ID, apiKey: "key" })).success).toBe(false);
    mocks.demo = false;
    mocks.resolveImportActor.mockResolvedValue(null);
    expect((await stageGreenhouseImportAction({ jobId: JOB_ID, apiKey: "key" })).success).toBe(false);
    expect(mocks.fetchGreenhouse).not.toHaveBeenCalled();
  });
});

describe("continueCandidateImportAction", () => {
  it("only continues the session user's own import, re-checking access to its job", async () => {
    mocks.ownRun = [];
    expect((await continueCandidateImportAction({ importId: IMPORT_ID })).success).toBe(false);
    expect(mocks.processImportBatch).not.toHaveBeenCalled();

    mocks.ownRun = [{ id: IMPORT_ID, jobId: JOB_ID }];
    mocks.requireJobPermission.mockRejectedValue(new Error("no access"));
    expect((await continueCandidateImportAction({ importId: IMPORT_ID })).success).toBe(false);
    expect(mocks.processImportBatch).not.toHaveBeenCalled();
  });

  it("writes one batch and returns the progress", async () => {
    mocks.ownRun = [{ id: IMPORT_ID, jobId: JOB_ID }];
    mocks.processImportBatch.mockResolvedValue({ claimed: true, status: "running", processedNow: 25 });
    mocks.getImportView.mockResolvedValue({ run: { status: "running" }, rows: [], filter: "problems", filterTotal: 0 });
    const result = await continueCandidateImportAction({ importId: IMPORT_ID });
    expect(result).toMatchObject({ success: true, busy: false });
    expect(mocks.processImportBatch).toHaveBeenCalledWith(
      expect.objectContaining({ importId: IMPORT_ID, maxRows: 25 }),
    );
  });
});
