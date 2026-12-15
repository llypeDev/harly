import { describe, expect, it } from "vitest";

import { parseImportRow, stagedImportValues } from "./rows";

describe("parseImportRow", () => {
  it("normalizes a complete row", () => {
    const result = parseImportRow({
      firstName: " Ada ",
      lastName: "Lovelace",
      email: "Ada@Example.COM",
      linkedinUrl: "linkedin.com/in/ada",
      skills: JSON.stringify(["Math", " ", "Engines"]),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toMatchObject({
      firstName: "Ada",
      email: "ada@example.com",
      linkedinUrl: "https://linkedin.com/in/ada",
      phone: null,
      skills: ["Math", "Engines"],
      educationEntries: [],
    });
  });

  it("names the first missing or invalid required field", () => {
    expect(parseImportRow({ lastName: "Lovelace", email: "ada@example.com" })).toEqual({
      ok: false,
      issue: "firstNameRequired",
    });
    expect(parseImportRow({ firstName: "Ada", email: "ada@example.com" })).toEqual({
      ok: false,
      issue: "lastNameRequired",
    });
    expect(parseImportRow({ firstName: "Ada", lastName: "Lovelace", email: "not-an-email" })).toEqual({
      ok: false,
      issue: "invalidEmailAddress",
    });
    expect(parseImportRow(null)).toEqual({ ok: false, issue: "firstNameRequired" });
  });

  it("drops unreadable lists and links instead of failing the row", () => {
    const result = parseImportRow({
      firstName: "Ada",
      lastName: "Lovelace",
      email: "ada@example.com",
      skills: "not json",
      websiteUrl: "http://",
      educationEntries: JSON.stringify([{ id: "e1", school: "Cambridge" }, { school: "missing id" }]),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.skills).toEqual([]);
    expect(result.value.websiteUrl).toBeNull();
    expect(result.value.educationEntries).toEqual([{ id: "e1", school: "Cambridge" }]);
  });
});

describe("stagedImportValues", () => {
  it("keeps known non-empty text values only", () => {
    expect(
      stagedImportValues({
        firstName: "Ada",
        lastName: "",
        email: "ada@example.com",
        password: "secret",
        phone: 5551234,
      }),
    ).toEqual({ firstName: "Ada", email: "ada@example.com" });
  });

  it("cuts very long values", () => {
    const staged = stagedImportValues({ summary: "x".repeat(30_000) });
    expect(staged.summary).toHaveLength(20_000);
  });
});
