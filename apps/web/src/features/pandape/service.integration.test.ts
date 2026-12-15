import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";

import { applications, candidates, db, externalReferences, jobs, jobStages, poolEntries } from "@harly/db";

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
  processImportBatch,
  resolveImportActor,
  stageCandidateImport,
  startImport,
} from "@/features/candidates/import/service";

import { importPandapeVacancies } from "./service";

describe.skipIf(!runPipelineIntegration)("Pandapé migration (database)", () => {
  let fx: PipelineFixture;
  let admin: string;
  const users: string[] = [];

  beforeAll(async () => {
    fx = await createPipelineFixture();
    admin = await addMember(fx.workspaceId, "admin", "pandape");
    users.push(admin);
  });

  afterAll(async () => {
    await fx?.cleanup();
    await removeUsers(users);
  });

  it("creates jobs once per vacancy and routes export rows to them or the pool", async () => {
    const vacancyId = Math.floor(1_000_000 + Math.random() * 8_000_000);
    const vacancy = {
      idVacancy: vacancyId,
      job: "Vendedor(a) sintético",
      description: "Vaga de teste",
      city: "Cidade Exemplo",
      status: 3,
      publishedDate: "2026-10-01T00:00:00",
      numberVacancies: 2,
      tags: ["varejo"],
    };
    const folders = new Map([
      [vacancyId, [
        { idVacancyFolder: 1, name: "Inscritos", sort: 1 },
        { idVacancyFolder: 2, name: "Contratados", sort: 2 },
        { idVacancyFolder: 3, name: "Descartados", sort: 3 },
      ]],
    ]);
    const first = await importPandapeVacancies({ workspaceId: fx.workspaceId, actorUserId: admin, vacancies: [vacancy], foldersByVacancy: folders, stageKinds: {} });
    expect(first[0]).toMatchObject({ outcome: "created" });
    const jobId = (first[0] as { jobId: string }).jobId;
    const second = await importPandapeVacancies({ workspaceId: fx.workspaceId, actorUserId: admin, vacancies: [vacancy], foldersByVacancy: folders, stageKinds: {} });
    expect(second[0]).toMatchObject({ outcome: "skipped", jobId });
    const [job] = await db.select().from(jobs).where(eq(jobs.id, jobId));
    expect(job?.status).toBe("closed");
    const stages = await db.select({ kind: jobStages.kind }).from(jobStages).where(eq(jobStages.jobId, jobId));
    expect(stages.map((stage) => stage.kind).sort()).toEqual(["applied", "hired", "rejected"]);
    const refs = await db.select().from(externalReferences).where(eq(externalReferences.entityId, jobId));
    expect(refs).toHaveLength(1);

    const actor = await resolveImportActor(fx.workspaceId, admin, null);
    if (!actor) throw new Error("admin should have full access");
    const tag = randomUUID().slice(0, 8);
    const staged = await stageCandidateImport({
      actor,
      jobId: null,
      source: "pandape",
      rows: [
        { rowNumber: 2, values: { firstName: "Routed", lastName: tag, email: `routed-${tag}@example.test`, "meta:vacancies": String(vacancyId), "meta:appliedAt": "2026-10-05", "meta:source": "indeed" } },
        { rowNumber: 3, values: { firstName: "Pooled", lastName: tag, email: `pooled-${tag}@example.test` } },
      ],
    });
    if (!staged.ok) throw new Error(staged.code);
    const appended = await stageCandidateImport({
      actor,
      jobId: null,
      source: "pandape",
      appendTo: staged.importId,
      rows: [{ rowNumber: 4, values: { firstName: "Routed", lastName: tag, email: `routed-${tag}@example.test` } }],
    });
    expect(appended).toEqual({ ok: true, importId: staged.importId });
    expect(await startImport({ workspaceId: fx.workspaceId, userId: admin, importId: staged.importId })).toEqual({ ok: true });
    await processImportBatch({ importId: staged.importId, maxRows: 10, timeBudgetMs: 20_000 });

    const [routed] = await db.select().from(candidates).where(eq(candidates.email, `routed-${tag}@example.test`));
    const [routedApp] = await db.select().from(applications).where(and(eq(applications.candidateId, routed!.id), eq(applications.jobId, jobId)));
    expect(routedApp?.source).toBe("indeed");
    expect(routedApp?.appliedAt.toISOString().slice(0, 10)).toBe("2026-10-05");
    const [pooled] = await db.select().from(candidates).where(eq(candidates.email, `pooled-${tag}@example.test`));
    expect(await db.select().from(applications).where(eq(applications.candidateId, pooled!.id))).toHaveLength(0);
    expect(await db.select().from(poolEntries).where(eq(poolEntries.candidateId, pooled!.id))).toHaveLength(1);
  });
});
