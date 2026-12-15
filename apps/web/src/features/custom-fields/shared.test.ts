import { describe, expect, it } from "vitest";

import {
  activeDefinitions,
  customFieldKeyFromLabel,
  customFieldsForApi,
  customFieldValueText,
  describeCustomFields,
  normalizeCustomFieldValue,
  publicJobCustomFields,
  readCustomFieldsFromForm,
  validateCustomFieldValues,
  type CustomFieldDefinitionView,
} from "./shared";

function field(overrides: Partial<CustomFieldDefinitionView>): CustomFieldDefinitionView {
  return {
    id: overrides.key ?? "id",
    entity: "candidate",
    key: "notice",
    label: "Notice period",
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

const level = field({
  key: "level",
  label: "Level",
  type: "select",
  options: [
    { id: "opt_jr", label: "Junior" },
    { id: "opt_sr", label: "Senior" },
  ],
});
const langs = field({
  key: "langs",
  label: "Languages",
  type: "multi_select",
  options: [
    { id: "opt_en", label: "English" },
    { id: "opt_pt", label: "Portuguese" },
  ],
});

describe("customFieldKeyFromLabel", () => {
  it("makes a stable snake_case key that starts with a letter", () => {
    expect(customFieldKeyFromLabel("Notice period")).toBe("notice_period");
    expect(customFieldKeyFromLabel("Pretensão salarial (R$)")).toBe("pretensao_salarial_r");
    expect(customFieldKeyFromLabel("2nd interviewer")).toBe("field_2nd_interviewer");
    expect(customFieldKeyFromLabel("!!!")).toBe("field");
    expect(customFieldKeyFromLabel("x".repeat(60))).toHaveLength(40);
  });
});

describe("normalizeCustomFieldValue", () => {
  it("treats blank input as no value", () => {
    expect(normalizeCustomFieldValue(field({}), "  ")).toEqual({ ok: true, value: null });
    expect(normalizeCustomFieldValue(langs, [])).toEqual({ ok: true, value: null });
  });

  it("checks each type", () => {
    expect(normalizeCustomFieldValue(field({ type: "number" }), "12,5")).toEqual({ ok: true, value: 12.5 });
    expect(normalizeCustomFieldValue(field({ type: "number" }), "abc")).toEqual({ ok: false, error: "notANumber" });
    expect(normalizeCustomFieldValue(field({ type: "date" }), "2026-02-30")).toEqual({ ok: false, error: "invalidDate" });
    expect(normalizeCustomFieldValue(field({ type: "date" }), "2026-12-15T10:00:00Z")).toEqual({ ok: true, value: "2026-12-15" });
    expect(normalizeCustomFieldValue(field({ type: "checkbox" }), "Sim")).toEqual({ ok: true, value: true });
    expect(normalizeCustomFieldValue(field({ type: "checkbox" }), "maybe")).toEqual({ ok: false, error: "notABoolean" });
    expect(normalizeCustomFieldValue(field({ type: "url" }), "javascript:alert(1)")).toEqual({ ok: false, error: "invalidUrl" });
    expect(normalizeCustomFieldValue(field({ type: "url" }), "https://example.test/a")).toEqual({ ok: true, value: "https://example.test/a" });
    expect(normalizeCustomFieldValue(field({ type: "text" }), "x".repeat(501))).toEqual({ ok: false, error: "tooLong" });
  });

  it("accepts option ids or labels for selects, and comma lists for multi-selects", () => {
    expect(normalizeCustomFieldValue(level, "senior")).toEqual({ ok: true, value: "opt_sr" });
    expect(normalizeCustomFieldValue(level, "opt_jr")).toEqual({ ok: true, value: "opt_jr" });
    expect(normalizeCustomFieldValue(level, "Lead")).toEqual({ ok: false, error: "unknownOption" });
    expect(normalizeCustomFieldValue(langs, "English, portuguese, English")).toEqual({
      ok: true,
      value: ["opt_en", "opt_pt"],
    });
  });
});

describe("validateCustomFieldValues", () => {
  const notice = field({ key: "notice", required: true });
  const old = field({ key: "old", archived: true });
  const definitions = [notice, level, old];

  it("refuses unknown keys, archived writes and missing required values", () => {
    const result = validateCustomFieldValues(definitions, { nope: "x", old: "new" }, {
      existing: { old: "kept" },
      mode: "replace",
      enforceRequired: true,
    });
    expect(result).toEqual({
      ok: false,
      errors: [
        { key: "nope", code: "unknownField" },
        { key: "old", code: "archivedField" },
        { key: "notice", code: "required" },
      ],
    });
  });

  it("replace keeps archived values and drops active ones not sent", () => {
    expect(
      validateCustomFieldValues(definitions, { notice: "30 days" }, {
        existing: { notice: "15 days", level: "opt_jr", old: "kept" },
        mode: "replace",
        enforceRequired: true,
      }),
    ).toEqual({ ok: true, values: { notice: "30 days", old: "kept" } });
  });

  it("merge changes only the keys sent, and null clears", () => {
    expect(
      validateCustomFieldValues(definitions, { level: "Senior", notice: null }, {
        existing: { notice: "15 days", old: "kept" },
        mode: "merge",
        enforceRequired: false,
      }),
    ).toEqual({ ok: true, values: { old: "kept", level: "opt_sr" } });
  });

  it("lets an API client echo an archived value unchanged", () => {
    expect(
      validateCustomFieldValues(definitions, { old: "kept" }, {
        existing: { old: "kept" },
        mode: "merge",
        enforceRequired: false,
      }).ok,
    ).toBe(true);
  });
});

describe("public job fields", () => {
  const cost = field({ entity: "job", key: "cost_center", label: "Cost center", isPublic: false });
  const team = field({ entity: "job", key: "team_size", label: "Team size", type: "number", isPublic: true });
  const seniority = field({ ...level, entity: "job", isPublic: true });
  const gone = field({ entity: "job", key: "gone", label: "Gone", isPublic: true, archived: true });
  const definitions = [cost, team, seniority, gone];
  const values = { cost_center: "CC-42", team_size: 6, level: "opt_sr", gone: "x", stray: "y" };

  it("only returns active fields marked public, with option labels", () => {
    expect(publicJobCustomFields(definitions, values)).toEqual([
      { key: "team_size", label: "Team size", value: 6 },
      { key: "level", label: "Level", value: "Senior" },
    ]);
  });

  it("never treats candidate fields as public", () => {
    expect(publicJobCustomFields([field({ isPublic: true, key: "notice" })], { notice: "x" })).toEqual([]);
  });

  it("returns only defined keys to API callers", () => {
    expect(customFieldsForApi(definitions, values)).toEqual({
      cost_center: "CC-42",
      team_size: 6,
      level: "opt_sr",
      gone: "x",
    });
  });
});

describe("display helpers", () => {
  it("formats values and lists only fields with one", () => {
    expect(customFieldValueText(langs, ["opt_pt", "opt_en"])).toBe("Portuguese, English");
    expect(customFieldValueText(field({ type: "checkbox" }), false, { yes: "Sim", no: "Não" })).toBe("Não");
    expect(describeCustomFields([level, langs], { level: "opt_jr" })).toEqual([
      { key: "level", label: "Level", type: "select", value: "opt_jr", text: "Junior", archived: false },
    ]);
    expect(activeDefinitions([field({ key: "b", position: 2 }), field({ key: "a", position: 1 }), field({ key: "z", archived: true })], "candidate").map((item) => item.key)).toEqual(["a", "b"]);
  });

  it("reads the hidden form value", () => {
    const form = new FormData();
    expect(readCustomFieldsFromForm(form)).toBeUndefined();
    form.set("customFields", JSON.stringify({ notice: "30" }));
    expect(readCustomFieldsFromForm(form)).toEqual({ notice: "30" });
    form.set("customFields", "[1]");
    expect(readCustomFieldsFromForm(form)).toBeUndefined();
  });
});
