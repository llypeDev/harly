import { describe, expect, it } from "vitest";

import { briefSummaryInput, validateBriefSummary } from "./grounding";
import type { Brief, BriefItem } from "./types";

function item(key: string, overrides: Partial<BriefItem> = {}): BriefItem {
  return {
    key,
    kind: "noMovement",
    section: "stalled",
    fingerprint: "f",
    priority: 50,
    href: "/dashboard",
    values: { candidate: "Ana Soto", job: "Backend Engineer", stage: "Interview", days: 20, slaDays: 14 },
    facts: { job: "Backend Engineer", stage: "Interview", daysInStage: 20, slaDays: 14 },
    suggestion: null,
    ...overrides,
  };
}

const brief: Brief = {
  generatedAt: "2026-12-15T10:00:00.000Z",
  dayKey: "2026-12-15",
  totalItems: 3,
  factsHash: "abc",
  sections: [
    { section: "stalled", total: 2, href: "/x", items: [item("noMovement:a"), item("noMovement:b")] },
    {
      section: "followUps",
      total: 1,
      href: "/y",
      items: [
        item("offerExpiring:c", {
          kind: "offerExpiring",
          section: "followUps",
          facts: { job: "Designer II", hoursLeft: 10 },
        }),
      ],
    },
  ],
};

describe("briefSummaryInput", () => {
  it("gives the model short references and no names", () => {
    const input = briefSummaryInput(brief);
    expect(input.items.map((entry) => entry.ref)).toEqual(["r1", "r2", "r3"]);
    expect(input.refs.get("r3")).toBe("offerExpiring:c");
    expect(JSON.stringify(input.items)).not.toContain("Ana Soto");
    expect(input.totals).toEqual({ all: 3, stalled: 2, followUps: 1 });
  });
});

describe("validateBriefSummary", () => {
  const input = briefSummaryInput(brief);

  it("keeps sentences grounded in the items they name", () => {
    const summary = validateBriefSummary(
      {
        sentences: [
          { text: "An offer for Designer II expires in 10 hours.", refs: ["r3"] },
          { text: "2 candidates have been in Interview for 20 days.", refs: ["r1", "r2"] },
        ],
      },
      input,
    );
    expect(summary?.sentences).toEqual([
      { text: "An offer for Designer II expires in 10 hours.", itemKeys: ["offerExpiring:c"] },
      { text: "2 candidates have been in Interview for 20 days.", itemKeys: ["noMovement:a", "noMovement:b"] },
    ]);
  });

  it("drops sentences with unknown references or none", () => {
    const summary = validateBriefSummary(
      {
        sentences: [
          { text: "Something else.", refs: ["r9"] },
          { text: "No references.", refs: [] },
          { text: "A candidate is stalled.", refs: ["r1"] },
        ],
      },
      input,
    );
    expect(summary?.sentences.map((sentence) => sentence.text)).toEqual(["A candidate is stalled."]);
  });

  it("drops sentences that state numbers not in the facts", () => {
    const summary = validateBriefSummary(
      { sentences: [{ text: "The offer expires in 7 hours.", refs: ["r3"] }] },
      input,
    );
    expect(summary).toBeNull();
  });

  it("strips markdown and inline references, and caps the number of sentences", () => {
    const summary = validateBriefSummary(
      {
        sentences: Array.from({ length: 6 }, () => ({ text: "**Follow up** on the [r1] candidate.", refs: ["r1"] })),
      },
      input,
    );
    expect(summary?.sentences).toHaveLength(4);
    expect(summary?.sentences[0]!.text).toBe("Follow up on the candidate.");
  });

  it("returns null for anything that is not a summary", () => {
    expect(validateBriefSummary(null, input)).toBeNull();
    expect(validateBriefSummary({ sentences: "nope" }, input)).toBeNull();
    expect(validateBriefSummary({ sentences: [] }, input)).toBeNull();
  });
});
