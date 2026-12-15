import { describe, expect, it } from "vitest";
import type { Job } from "@harly/db";

import type { CustomFieldDefinitionView } from "@/features/custom-fields/shared";

import {
  serializeJob,
  serializeJobForKey,
  serializeJobForPublishableKey,
  serializePublicJob,
} from "./serialize";

const links = {
  boardUrl: "https://jobs.example.test",
  jobUrl: (slug: string) => `https://jobs.example.test/jobs/${slug}`,
  applyUrl: (slug: string) => `https://jobs.example.test/jobs/${slug}/apply`,
} as never;

const job = {
  id: "11111111-1111-4111-8111-111111111111",
  title: "Platform engineer",
  slug: "platform-engineer",
  status: "open",
  department: "Engineering",
  location: "Remote",
  employmentType: "full_time",
  workplaceType: "remote",
  description: "<p>Build the platform.</p>",
  contentSections: [],
  requirements: null,
  benefits: null,
  keywords: ["kubernetes"],
  salaryMin: null,
  salaryMax: null,
  currency: null,
  salaryPeriod: null,
  validThrough: null,
  openings: 2,
  closedAt: null,
  closedReason: null,
  publishedAt: new Date("2026-12-01T00:00:00Z"),
  createdAt: new Date("2026-11-01T00:00:00Z"),
  updatedAt: new Date("2026-12-01T00:00:00Z"),
  customFields: { cost_center: "CC-42", budget_code: "B-7", team_size: 6, gone: "old" },
} as unknown as Job;

function definition(overrides: Partial<CustomFieldDefinitionView>): CustomFieldDefinitionView {
  return {
    id: overrides.key ?? "id",
    entity: "job",
    key: "cost_center",
    label: "Cost center",
    type: "text",
    options: [],
    required: false,
    helpText: null,
    isPublic: false,
    position: 0,
    archived: false,
    ...overrides,
  };
}

const definitions = [
  definition({ key: "cost_center", label: "Cost center" }),
  definition({ key: "budget_code", label: "Budget code" }),
  definition({ key: "team_size", label: "Team size", type: "number", isPublic: true }),
  definition({ key: "gone", label: "Gone", isPublic: true, archived: true }),
];

const PRIVATE_VALUES = ["CC-42", "B-7", "old"];

function leaks(value: unknown): string[] {
  const text = JSON.stringify(value);
  return PRIVATE_VALUES.filter((secret) => text.includes(secret));
}

describe("job custom fields on public surfaces", () => {
  it("publishable keys only get fields marked public", () => {
    const body = serializeJobForPublishableKey(job, definitions);
    expect(body.customFields).toEqual({ team_size: 6 });
    expect(leaks(body)).toEqual([]);
    expect(body).not.toHaveProperty("keywords");
    expect(body).not.toHaveProperty("openings");
  });

  it("publishable keys get no custom field without definitions", () => {
    const body = serializeJobForKey(job, "publishable");
    expect(body.customFields).toEqual({});
    expect(leaks(body)).toEqual([]);
  });

  it("the public jobs API and widget only get public fields, with labels", () => {
    const body = serializePublicJob(job, links, definitions);
    expect(body.customFields).toEqual([{ key: "team_size", label: "Team size", value: 6 }]);
    expect(leaks(body)).toEqual([]);
  });

  it("secret keys and webhooks get every stored value", () => {
    expect(serializeJob(job).customFields).toEqual(job.customFields);
    expect(serializeJobForKey(job, "secret", definitions).customFields).toEqual(job.customFields);
  });
});
