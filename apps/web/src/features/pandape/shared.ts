/**
 * Client-safe rules for the Pandapé migration: vacancy statuses, the stage-kind
 * suggestions for Pandapé's process folders, how a folder list becomes a Harly
 * pipeline, and the column presets of Pandapé's candidate export.
 * No server imports.
 */
import type { StageKind } from "@harly/db/stage-kind";

/** Most processes one migration step may load folders for or create. */
export const MAX_PANDAPE_SELECTION = 200;

/** Pandapé `VacancyStatus` values (Vacancy/List). */
export const PANDAPE_VACANCY_STATUSES = {
  1: "pendingPublication",
  2: "published",
  3: "deactivated",
  4: "deleted",
  5: "requested",
  6: "assigned",
  7: "expired",
} as const;

export type PandapeVacancyStatusKey =
  | (typeof PANDAPE_VACANCY_STATUSES)[keyof typeof PANDAPE_VACANCY_STATUSES]
  | "unknown";

export function pandapeStatusKey(status: number): PandapeVacancyStatusKey {
  return PANDAPE_VACANCY_STATUSES[status as keyof typeof PANDAPE_VACANCY_STATUSES] ?? "unknown";
}

/**
 * The status a migrated job starts in. Nothing goes live by surprise: open and
 * pending Pandapé processes become drafts to review and publish, and ended
 * ones (deactivated, deleted, expired) are imported closed.
 */
export function harlyStatusForPandape(status: number): "draft" | "closed" {
  return status === 3 || status === 4 || status === 7 ? "closed" : "draft";
}

/** Stage kinds a Pandapé folder can map to ("withdrawn" has no Pandapé equivalent). */
export const PANDAPE_STAGE_KINDS = [
  "applied",
  "screening",
  "interview",
  "offer",
  "hired",
  "rejected",
  "custom",
] as const satisfies readonly StageKind[];
export type PandapeStageKind = (typeof PANDAPE_STAGE_KINDS)[number];

export function isPandapeStageKind(value: unknown): value is PandapeStageKind {
  return (PANDAPE_STAGE_KINDS as readonly unknown[]).includes(value);
}

/** Lower case, no accents, single spaces: for matching names and headers. */
export function foldText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[_\-/|.:()]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeFolderName(name: string): string {
  return name.trim().replace(/\s+/g, " ");
}

const STAGE_KIND_RULES: ReadonlyArray<[RegExp, PandapeStageKind]> = [
  [/\b(descart|reprov|recusad|rejeitad|eliminad|desclassificad|nao aprovad|desist)/, "rejected"],
  [/\b(contratad|admitid|admissao|efetivad|hired)/, "hired"],
  [/\b(proposta|oferta|offer)/, "offer"],
  [/\b(entrevista|dinamica|painel|gestor|interview|\bpi\b)/, "interview"],
  [/\b(triagem|teste|prova|avaliac|questionario|analise|curricul|screening|pre selec)/, "screening"],
  [/\b(lead|inscrit|candidat|recebid|novo|applied|cadastr)/, "applied"],
];

/**
 * A suggested kind for a Pandapé folder, from its name. Only a starting point
 * shown in the mapping step: what the importer confirms is stored as the
 * stage's kind, and Harly never reads meaning from the name afterwards.
 */
export function suggestPandapeStageKind(name: string): PandapeStageKind {
  const folded = ` ${foldText(name)} `;
  for (const [pattern, kind] of STAGE_KIND_RULES) {
    if (pattern.test(folded)) return kind;
  }
  return "custom";
}

export function isTerminalPandapeKind(kind: PandapeStageKind): boolean {
  return kind === "hired" || kind === "rejected";
}

export type PandapeFolder = { name: string; sort: number };

/** Distinct folder names across processes, in the order they first appear. */
export function distinctFolderNames(folderLists: readonly (readonly PandapeFolder[])[]): string[] {
  const names = new Map<string, number>();
  for (const folders of folderLists) {
    for (const folder of folders) {
      const name = normalizeFolderName(folder.name);
      if (!name) continue;
      names.set(name, Math.min(names.get(name) ?? Number.MAX_SAFE_INTEGER, folder.sort));
    }
  }
  return [...names.entries()].sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0])).map(([name]) => name);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Pandapé descriptions arrive as HTML or as plain text. Plain text becomes
 * paragraphs; HTML is kept for the server to sanitize like any job description.
 */
export function pandapeDescriptionHtml(description: string | null | undefined): string {
  const text = (description ?? "").trim();
  if (!text) return "";
  if (/<\/?(p|br|ul|ol|li|strong|b|em|i|u|h[1-6]|div|span|a|table|tr|td)\b[^>]*>/i.test(text)) return text;
  return text
    .split(/\n\s*\n/)
    .map((paragraph) => `<p>${escapeHtml(paragraph.trim()).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

/** Column headers of Pandapé's candidate export that name the process (vacancy). */
export const PANDAPE_VACANCY_HEADERS = [
  "vaga",
  "processo",
  "processo seletivo",
  "nome da vaga",
  "titulo da vaga",
  "cargo da vaga",
  "id vaga",
  "id da vaga",
  "idvacancy",
  "codigo da vaga",
  "referencia da vaga",
];

/** Column headers of Pandapé's candidate export that name the candidate's folder. */
export const PANDAPE_STAGE_HEADERS = [
  "etapa",
  "etapa atual",
  "pasta",
  "fase",
  "status da candidatura",
  "situacao",
];

/** The process and folder columns of a Pandapé export, when present. */
export function findPandapeColumns(headers: readonly string[]): { vacancy?: number; stage?: number } {
  const folded = headers.map(foldText);
  const vacancy = folded.findIndex((header) => PANDAPE_VACANCY_HEADERS.includes(header));
  const stage = folded.findIndex((header) => PANDAPE_STAGE_HEADERS.includes(header));
  return {
    ...(vacancy >= 0 ? { vacancy } : {}),
    ...(stage >= 0 ? { stage } : {}),
  };
}
