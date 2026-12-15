import { describe, expect, it } from "vitest";

import {
  allowedImportDecisions,
  defaultImportDecision,
  importApplicationSource,
} from "./import-types";

describe("import decisions", () => {
  it("only skips a row with a problem", () => {
    const row = { issue: "duplicateInFile", matchCandidateId: null, matchExactEmail: false };
    expect(allowedImportDecisions(row)).toEqual(["skip"]);
    expect(defaultImportDecision({ ...row, matchConfidence: null })).toBe("skip");
  });

  it("cannot create a second profile for an email that already has one", () => {
    expect(
      allowedImportDecisions({ issue: null, matchCandidateId: "c1", matchExactEmail: true }),
    ).toEqual(["merge", "skip"]);
  });

  it("merges strong matches and creates for name-only or no match by default", () => {
    expect(defaultImportDecision({ issue: null, matchCandidateId: "c1", matchConfidence: "high" })).toBe("merge");
    expect(defaultImportDecision({ issue: null, matchCandidateId: "c1", matchConfidence: "medium" })).toBe("create");
    expect(defaultImportDecision({ issue: null, matchCandidateId: null, matchConfidence: null })).toBe("create");
    expect(
      allowedImportDecisions({ issue: null, matchCandidateId: "c1", matchExactEmail: false }),
    ).toEqual(["merge", "create", "skip"]);
    expect(
      allowedImportDecisions({ issue: null, matchCandidateId: null, matchExactEmail: false }),
    ).toEqual(["create", "skip"]);
  });
});

describe("importApplicationSource", () => {
  it("records the real provider, keeping csv_import for files", () => {
    expect(importApplicationSource("csv")).toBe("csv_import");
    expect(importApplicationSource("greenhouse")).toBe("greenhouse_import");
    expect(importApplicationSource("join")).toBe("join_import");
  });
});
