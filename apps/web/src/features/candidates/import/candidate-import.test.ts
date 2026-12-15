import { describe, expect, it } from "vitest";

import {
  buildCandidateImportRows,
  prepareCandidateImport,
  validateCandidateImportMapping,
} from "./candidate-import";

describe("prepareCandidateImport", () => {
  it("accepts UTF-8 BOM and semicolon-separated exports", () => {
    expect(prepareCandidateImport("\ufeffFull name;Email\nAda Lovelace;ada@example.com")).toMatchObject({
      headers: ["Full name", "Email"],
      dataRows: [["Ada Lovelace", "ada@example.com"]],
      delimiter: ";",
    });
  });

  it("rejects duplicate headers before a user can map the file", () => {
    expect(prepareCandidateImport("Email,email\na@example.com,b@example.com")).toEqual({
      error: { code: "duplicateHeader", header: "email" },
    });
  });
});

describe("buildCandidateImportRows", () => {
  it("splits a Full name export into the required candidate names and preserves source row numbers", () => {
    const result = buildCandidateImportRows({
      dataRows: [["Ada Lovelace", "ada@example.com"]],
      mapping: { fullName: 0, email: 1 },
    });

    expect(result).toEqual([
      {
        rowNumber: 2,
        values: {
          firstName: "Ada",
          lastName: "Lovelace",
          email: "ada@example.com",
          phone: "",
          location: "",
          linkedinUrl: "",
          githubUrl: "",
          websiteUrl: "",
          headline: "",
        },
      },
    ]);
  });
});

describe("validateCandidateImportMapping", () => {
  it("requires either full name or both name columns, and never permits one column twice", () => {
    expect(validateCandidateImportMapping({ email: 1 })).toBe("nameRequired");
    expect(validateCandidateImportMapping({ fullName: 0, email: 0 })).toBe("duplicateColumn");
  });
});

describe("custom field columns", () => {
  it("auto-maps headers that match a field's label or key and carries the values as cf:<key>", async () => {
    const { autoMapCustomFieldColumns, validateCandidateImportMapping } = await import("./candidate-import");
    const headers = ["Name", "Email", "Notice period", "visa_status"];
    const customMapping = autoMapCustomFieldColumns(
      headers,
      [
        { key: "notice_period", label: "Notice period" },
        { key: "visa_status", label: "Visa" },
        { key: "unused", label: "Unused" },
      ],
      [0, 1],
    );
    expect(customMapping).toEqual({ notice_period: 2, visa_status: 3 });
    const [row] = buildCandidateImportRows({
      dataRows: [["Ada Lovelace", "ada@example.test", "30 days", ""]],
      mapping: { fullName: 0, email: 1 },
      customMapping,
    });
    expect(row?.values["cf:notice_period"]).toBe("30 days");
    expect(row?.values).not.toHaveProperty("cf:visa_status");
    expect(validateCandidateImportMapping({ fullName: 0, email: 1 }, { notice_period: 1 })).toBe("duplicateColumn");
  });
});
