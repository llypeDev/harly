import { describe, expect, it } from "vitest";

import type { MergeProfile } from "@/features/candidates/merge-fields";

import { importMergeChanges } from "./merge-row";
import { parseImportRow, type ParsedImportRow } from "./rows";

const EXISTING: MergeProfile = {
  firstName: "Ada",
  lastName: "Lovelace",
  email: "ada@example.test",
  phone: null,
  address: "1 Example Street",
  location: "London",
  linkedinUrl: null,
  githubUrl: null,
  websiteUrl: null,
  avatarUrl: null,
  headline: "Mathematician",
  summary: null,
  timezone: "Europe/London",
  preferredEmailLocale: "en",
  experienceYears: 10,
  skills: ["Math"],
  educationEntries: [],
  experienceEntries: [],
};

function row(values: Record<string, string>): ParsedImportRow {
  const parsed = parseImportRow({ firstName: "Ada", lastName: "Lovelace", email: "ada@example.test", ...values });
  if (!parsed.ok) throw new Error(parsed.issue);
  return parsed.value;
}

describe("importMergeChanges", () => {
  it("fills empty fields, combines skills and keeps existing values by default", () => {
    const changes = importMergeChanges(
      EXISTING,
      row({
        phone: "+44 20 7946 0000",
        location: "Cambridge",
        headline: "Analyst",
        skills: JSON.stringify(["math", "Engines"]),
      }),
      false,
    );
    expect(changes).toEqual({
      phone: "+44 20 7946 0000",
      skills: ["Math", "Engines"],
    });
  });

  it("replaces existing values when the importer chose to update profiles", () => {
    const changes = importMergeChanges(
      EXISTING,
      row({ location: "Cambridge", headline: "Analyst", email: "ada.new@example.test" }),
      true,
    );
    expect(changes).toEqual({ location: "Cambridge", headline: "Analyst" });
    expect(changes).not.toHaveProperty("email");
  });

  it("never clears a value the import leaves empty", () => {
    expect(importMergeChanges(EXISTING, row({}), true)).toEqual({});
  });
});

describe("importMergeCustomFields", () => {
  it("fills empty custom fields and keeps the profile's values unless updating", async () => {
    const { importMergeCustomFields } = await import("./merge-row");
    const existing = { notice: "15 days" };
    expect(importMergeCustomFields(existing, { notice: "30 days", level: "opt_sr" }, false)).toEqual({
      notice: "15 days",
      level: "opt_sr",
    });
    expect(importMergeCustomFields(existing, { notice: "30 days" }, true)).toEqual({ notice: "30 days" });
    expect(importMergeCustomFields(existing, { notice: "30 days" }, false)).toBeNull();
  });
});
