import { describe, expect, it } from "vitest";

import {
  analyzeImportRows,
  importIdentityKeys,
  type ExistingImportCandidate,
  type StagedRowInput,
} from "./matching";
import { parseImportRow } from "./rows";

function staged(rowNumber: number, values: Record<string, string>): StagedRowInput {
  const parsed = parseImportRow(values);
  return {
    rowNumber,
    parsed: parsed.ok ? parsed.value : null,
    issue: parsed.ok ? null : parsed.issue,
  };
}

function existing(id: string, values: Partial<ExistingImportCandidate>): ExistingImportCandidate {
  return {
    id,
    firstName: "Someone",
    lastName: "Else",
    email: `${id}@example.test`,
    phone: null,
    location: null,
    headline: null,
    linkedinUrl: null,
    githubUrl: null,
    deleted: false,
    inScope: true,
    ...values,
  };
}

const ADA = { firstName: "Ada", lastName: "Lovelace", email: "ada@example.test" };

describe("analyzeImportRows", () => {
  it("creates a row with no match", () => {
    const [row] = analyzeImportRows([staged(2, ADA)], []);
    expect(row).toEqual({ rowNumber: 2, issue: null, match: null, decision: "create" });
  });

  it("skips invalid rows and later rows repeating an email, Gmail spelling included", () => {
    const rows = analyzeImportRows(
      [
        staged(2, { ...ADA, email: "ada.lovelace@gmail.com" }),
        staged(3, { ...ADA, email: "adalovelace+jobs@googlemail.com" }),
        staged(4, { ...ADA, email: "nope" }),
      ],
      [],
    );
    expect(rows.map((row) => [row.issue, row.decision])).toEqual([
      [null, "create"],
      ["duplicateInFile", "skip"],
      ["invalidEmailAddress", "skip"],
    ]);
  });

  it("merges into the live profile with the exact email, even when a trashed one shares it", () => {
    const [row] = analyzeImportRows(
      [staged(2, ADA)],
      [
        existing("trashed", { email: "ada@example.test", deleted: true }),
        existing("live", { email: "ADA@example.test", firstName: "Ada", lastName: "Lovelace" }),
      ],
    );
    expect(row?.issue).toBeNull();
    expect(row?.decision).toBe("merge");
    expect(row?.match).toMatchObject({
      candidateId: "live",
      confidence: "high",
      exactEmail: true,
    });
    expect(row?.match?.reasons).toEqual(expect.arrayContaining(["email", "name"]));
  });

  it("reports a trashed profile with the email when no live one has it", () => {
    const [row] = analyzeImportRows(
      [staged(2, ADA)],
      [existing("trashed", { email: "ada@example.test", deleted: true })],
    );
    expect(row).toMatchObject({ issue: "candidateInTrash", match: null, decision: "skip" });
  });

  it("does not reveal a candidate outside the importer's scope", () => {
    const [row] = analyzeImportRows(
      [staged(2, { ...ADA, phone: "+44 20 7946 0000" })],
      [
        existing("hidden", { email: "ada@example.test", inScope: false }),
        existing("hidden-phone", { phone: "020 7946 0000", inScope: false }),
      ],
    );
    expect(row).toMatchObject({ issue: "existsOutsideScope", match: null, decision: "skip" });

    const [other] = analyzeImportRows(
      [staged(2, { ...ADA, email: "other@example.test", phone: "+44 20 7946 0000" })],
      [existing("hidden-phone", { phone: "020 7946 0000", inScope: false })],
    );
    expect(other).toMatchObject({ issue: null, match: null, decision: "create" });
  });

  it("prefers a strong signal over a name, and flags a name-only match for review", () => {
    const rows = analyzeImportRows(
      [
        staged(2, { ...ADA, email: "ada@new.test", linkedinUrl: "https://www.linkedin.com/in/ada-l/" }),
        staged(3, { firstName: "Grace", lastName: "Hopper", email: "grace@new.test" }),
      ],
      [
        existing("same-name", { firstName: "Ada", lastName: "Lovelace" }),
        existing("same-linkedin", { linkedinUrl: "linkedin.com/in/Ada-L" }),
        existing("grace", { firstName: "Hopper", lastName: "Grace" }),
      ],
    );
    expect(rows[0]).toMatchObject({
      decision: "merge",
      match: { candidateId: "same-linkedin", confidence: "high", exactEmail: false },
    });
    expect(rows[1]).toMatchObject({
      decision: "create",
      match: { candidateId: "grace", confidence: "medium", reasons: ["name"] },
    });
  });

  it("never matches on a first or last name alone", () => {
    const [row] = analyzeImportRows(
      [staged(2, ADA)],
      [existing("ada-other", { firstName: "Ada", lastName: "Byron" })],
    );
    expect(row?.match).toBeNull();
  });
});

describe("importIdentityKeys", () => {
  it("collects one deduplicated list per signal", () => {
    const rows = [
      parseImportRow({ ...ADA, phone: "+54 11 5555-1234", githubUrl: "github.com/Ada" }),
      parseImportRow({ ...ADA, email: "Ada@Example.test" }),
    ].flatMap((result) => (result.ok ? [result.value] : []));
    expect(importIdentityKeys(rows)).toEqual({
      exactEmails: ["ada@example.test"],
      emailKeys: ["ada@example.test"],
      phoneKeys: ["55551234"],
      linkedins: [],
      githubs: ["ada"],
      nameKeys: ["ada lovelace"],
    });
  });
});
