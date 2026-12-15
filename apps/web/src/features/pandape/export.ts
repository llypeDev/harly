/**
 * Reading Pandapé's candidate export ("Exportar dados de candidatos inscritos",
 * one month per file, .csv or .xlsx) into import rows. Browser-safe and pure.
 *
 * The CSV comes as UTF-16LE without a byte order mark, every field quoted.
 * Columns (in order): Data da candidatura, Nome, Sobrenome, CPF, Data de
 * nascimento, Sexo, Telefone, Celular, E-mail, Cidade, Endereço, CEP, Idiomas,
 * Formação, Experiência profissional, Origem da candidatura, Histórico de
 * candidatura na empresa. There is no stage column.
 *
 * CPF, birth date and sex never land in standard fields; they reach Harly only
 * when the importer maps them to a candidate custom field.
 */
import { knownSourceKey } from "@/lib/application-attribution";

import { foldText } from "./shared";

/** Bytes → text, detecting UTF-16 (with or without BOM), UTF-8 and Windows-1252. */
export function decodeExportFile(data: ArrayBuffer): string {
  const bytes = new Uint8Array(data);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder("utf-8").decode(bytes.subarray(3));
  // No BOM: ASCII text in UTF-16 has a zero in every other byte.
  const sample = bytes.subarray(0, Math.min(bytes.length, 400));
  let evenZeros = 0;
  let oddZeros = 0;
  for (let index = 0; index < sample.length; index += 1) {
    if (sample[index] !== 0) continue;
    if (index % 2 === 0) evenZeros += 1;
    else oddZeros += 1;
  }
  const half = sample.length / 2;
  if (half > 0 && oddZeros > half * 0.3 && evenZeros < oddZeros / 4) return new TextDecoder("utf-16le").decode(bytes);
  if (half > 0 && evenZeros > half * 0.3 && oddZeros < evenZeros / 4) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/** The export's columns, by their folded header. */
export const PANDAPE_EXPORT_COLUMNS = {
  appliedAt: "data da candidatura",
  firstName: "nome",
  lastName: "sobrenome",
  cpf: "cpf",
  birthDate: "data de nascimento",
  sex: "sexo",
  phone: "telefone",
  mobile: "celular",
  email: "e mail",
  city: "cidade",
  address: "endereco",
  postalCode: "cep",
  languages: "idiomas",
  education: "formacao",
  experience: "experiencia profissional",
  origin: "origem da candidatura",
  history: "historico de candidatura na empresa",
} as const;

export type PandapeExportColumn = keyof typeof PANDAPE_EXPORT_COLUMNS;
export type PandapeExportColumns = Partial<Record<PandapeExportColumn, number>>;

/** Columns that only ever go to a custom field the importer chose. */
export const PANDAPE_SENSITIVE_COLUMNS: readonly PandapeExportColumn[] = ["cpf", "birthDate", "sex"];

export function pandapeExportColumns(headers: readonly string[]): PandapeExportColumns {
  const folded = headers.map(foldText);
  const columns: PandapeExportColumns = {};
  for (const [key, header] of Object.entries(PANDAPE_EXPORT_COLUMNS) as [PandapeExportColumn, string][]) {
    const index = folded.indexOf(header);
    if (index >= 0) columns[key] = index;
  }
  return columns;
}

/** True when the headers are those of Pandapé's candidate export. */
export function isPandapeExport(headers: readonly string[]): boolean {
  const columns = pandapeExportColumns(headers);
  return (
    columns.firstName !== undefined &&
    columns.lastName !== undefined &&
    columns.email !== undefined &&
    (columns.history !== undefined || columns.origin !== undefined)
  );
}

/** "dd/mm/yyyy" → "yyyy-mm-dd", or null. */
export function pandapeDate(value: string): string | null {
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(value.trim());
  if (!match) return null;
  const [, day, month, year] = match;
  const iso = `${year}-${month!.padStart(2, "0")}-${day!.padStart(2, "0")}`;
  const date = new Date(`${iso}T12:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(iso) ? iso : null;
}

/** "51-999998888" → "+55 51 999998888"; "+1-5551234567" → "+1 5551234567". */
export function pandapePhone(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  const international = /^\+(\d{1,3})\s*-\s*([\d\s().-]+)$/.exec(trimmed);
  if (international) return `+${international[1]} ${international[2]!.replace(/\D/g, "")}`;
  const local = /^\(?(\d{2})\)?\s*-?\s*([\d\s.-]{8,})$/.exec(trimmed);
  if (local) return `+55 ${local[1]} ${local[2]!.replace(/\D/g, "")}`;
  return trimmed;
}

/**
 * The Harly source key for "Origem da candidatura": `Origem:<canal>` keeps the
 * channel (Infojobs, Indeed, Linkedin Jobs, Pandapé's careers page…),
 * `Registrado por:<pessoa>` was added by a recruiter.
 */
export function pandapeSourceKey(origin: string): string | null {
  const value = origin.trim();
  if (!value) return null;
  const [label, ...rest] = value.split(":");
  const detail = rest.join(":").trim();
  const kind = foldText(label ?? "");
  if (kind.startsWith("registrado por")) return "manual";
  const channel = kind === "origem" ? detail : value;
  const folded = foldText(channel);
  if (!folded) return null;
  if (folded.includes("pandape") || folded.includes("inscricao espontanea")) return "career_page";
  if (folded.includes("linkedin")) return "linkedin";
  const known = knownSourceKey(channel);
  if (known) return known;
  const slug = folded.replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);
  return slug || null;
}

/** Pandapé process ids from "Histórico de candidatura na empresa" (`<id> - <title>`). */
export function pandapeVacancyIds(history: string): string[] {
  const ids: string[] = [];
  for (const entry of history.split(/\t+|\r?\n|\|/)) {
    const match = /^\s*(\d{4,12})\s*-/.exec(entry);
    if (match && !ids.includes(match[1]!)) ids.push(match[1]!);
  }
  return ids.slice(0, 50);
}

function entries(value: string): string[] {
  return value
    .split("|")
    .map((entry) => entry.trim().replace(/\s+/g, " "))
    .filter(Boolean)
    .slice(0, 30);
}

const STUDY_STATUSES = ["concluido", "cursando", "interrompido", "trancado"];

function newId(prefix: string, index: number): string {
  const random = globalThis.crypto?.randomUUID?.();
  return random ?? `${prefix}-${index}-${Date.now()}`;
}

/** "Escola X. Ensino Superior Administração. Concluído" → an education entry. */
export function pandapeEducation(value: string) {
  return entries(value).map((entry, index) => {
    const parts = entry.split(/\.\s+/).map((part) => part.trim().replace(/\.$/, "")).filter(Boolean);
    const last = parts.at(-1) ?? "";
    const status = STUDY_STATUSES.includes(foldText(last)) ? last : null;
    const body = status ? parts.slice(0, -1) : parts;
    return {
      id: newId("edu", index),
      school: body[0] ?? entry,
      degree: body.slice(1).join(". ") || null,
      field: null,
      startDate: null,
      endDate: null,
      description: status,
    };
  });
}

/** "Vendedor - Loja X. Vendas. R$ 2.000" → a work entry, without the salary. */
export function pandapeExperience(value: string) {
  return entries(value).map((entry, index) => {
    const withoutSalary = entry.replace(/\.?\s*R\$\s*[\d.,]*\s*$/i, "").trim();
    const parts = withoutSalary.split(/\.\s+/).map((part) => part.trim().replace(/\.$/, "")).filter(Boolean);
    return {
      id: newId("exp", index),
      company: "",
      title: parts[0] ?? withoutSalary,
      startDate: null,
      endDate: null,
      current: null,
      location: null,
      description: parts.slice(1).join(". ") || null,
    };
  });
}

/** "Inglês (Intermediário) | Português (Nativo)" → one skill entry per language. */
export function pandapeLanguages(value: string): string[] {
  return entries(value).slice(0, 20);
}

/**
 * One export row as import values: the profile fields, education, work history
 * and languages (as skills), plus the migration details the server uses to
 * route it (`meta:vacancies`, `meta:appliedAt`, `meta:source`).
 */
export function pandapeRowValues(cells: readonly string[], columns: PandapeExportColumns): Record<string, string> {
  const cell = (key: PandapeExportColumn) => {
    const index = columns[key];
    return index === undefined ? "" : (cells[index] ?? "").trim();
  };
  const values: Record<string, string> = {
    firstName: cell("firstName"),
    lastName: cell("lastName"),
    email: cell("email"),
    phone: pandapePhone(cell("mobile") || cell("phone")),
    location: cell("city"),
    address: [cell("address"), cell("postalCode") ? `CEP ${cell("postalCode")}` : ""].filter(Boolean).join(", "),
  };
  const languages = pandapeLanguages(cell("languages"));
  if (languages.length) values.skills = JSON.stringify(languages);
  const education = pandapeEducation(cell("education"));
  if (education.length) values.educationEntries = JSON.stringify(education);
  const experience = pandapeExperience(cell("experience"));
  if (experience.length) values.experienceEntries = JSON.stringify(experience);
  const appliedAt = pandapeDate(cell("appliedAt"));
  if (appliedAt) values["meta:appliedAt"] = appliedAt;
  const source = pandapeSourceKey(cell("origin"));
  if (source) values["meta:source"] = source;
  const vacancies = pandapeVacancyIds(cell("history"));
  if (vacancies.length) values["meta:vacancies"] = vacancies.join(",");
  for (const key of Object.keys(values)) if (!values[key]) delete values[key];
  return values;
}
