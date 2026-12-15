import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

import { candidates, customFieldDefinitions, db, jobs } from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

vi.mock("server-only", () => ({}));
vi.mock("@/i18n/server", () => ({
  getTranslations: async () => (key: string, values?: Record<string, unknown>) =>
    `${key}:${String(values?.field ?? "")}`,
}));

import { listCustomFieldDefinitions } from "./data";
import { validateEntityCustomFields } from "./server";
import { publicJobCustomFields } from "./shared";

describe.skipIf(!runPipelineIntegration)("custom fields (database)", () => {
  let fx: PipelineFixture;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    await db.insert(customFieldDefinitions).values([
      {
        workspaceId: fx.workspaceId,
        entity: "candidate",
        key: "notice",
        label: "Notice period",
        type: "number",
        required: true,
        position: 0,
      },
      {
        workspaceId: fx.workspaceId,
        entity: "job",
        key: "cost_center",
        label: "Cost center",
        type: "text",
        position: 0,
      },
      {
        workspaceId: fx.workspaceId,
        entity: "job",
        key: "team",
        label: "Team",
        type: "select",
        options: [{ id: "opt_platform", label: "Platform" }],
        isPublic: true,
        position: 1,
      },
    ]);
  });

  afterAll(async () => {
    await fx?.cleanup();
  });

  it("new rows start with no custom values", async () => {
    const { candidateId } = await fx.addApplication({ stageId: fx.stages.applied!.id });
    const [candidate] = await db
      .select({ customFields: candidates.customFields })
      .from(candidates)
      .where(eq(candidates.id, candidateId));
    expect(candidate?.customFields).toEqual({});
  });

  it("lists definitions per entity, in order", async () => {
    const jobFields = await listCustomFieldDefinitions(fx.workspaceId, { entity: "job" });
    expect(jobFields.map((field) => field.key)).toEqual(["cost_center", "team"]);
    expect(jobFields[1]?.isPublic).toBe(true);
  });

  it("validates and stores values against the workspace definitions", async () => {
    const refused = await validateEntityCustomFields({
      workspaceId: fx.workspaceId,
      entity: "candidate",
      values: {},
      mode: "replace",
      enforceRequired: true,
    });
    expect(refused.ok).toBe(false);

    const accepted = await validateEntityCustomFields({
      workspaceId: fx.workspaceId,
      entity: "job",
      values: { cost_center: "CC-42", team: "platform" },
      mode: "replace",
      enforceRequired: true,
    });
    expect(accepted).toMatchObject({ ok: true, values: { cost_center: "CC-42", team: "opt_platform" } });
    if (!accepted.ok) return;
    await db.update(jobs).set({ customFields: accepted.values }).where(eq(jobs.id, fx.jobId));
    const [job] = await db.select({ customFields: jobs.customFields }).from(jobs).where(eq(jobs.id, fx.jobId));
    expect(publicJobCustomFields(accepted.definitions, job?.customFields)).toEqual([
      { key: "team", label: "Team", value: "Platform" },
    ]);
  });
});
