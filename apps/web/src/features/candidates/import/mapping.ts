export type ImportFieldKey =
  | "fullName"
  | "firstName"
  | "lastName"
  | "email"
  | "phone"
  | "location"
  | "linkedinUrl"
  | "githubUrl"
  | "websiteUrl"
  | "headline";

export type ImportField = {
  key: ImportFieldKey;
  required: boolean;
};

export type ImportMapping = Partial<Record<ImportFieldKey, number>>;

export const IMPORT_FIELDS: ImportField[] = [
  { key: "fullName", required: false },
  { key: "firstName", required: true },
  { key: "lastName", required: true },
  { key: "email", required: true },
  { key: "phone", required: false },
  { key: "location", required: false },
  { key: "linkedinUrl", required: false },
  { key: "githubUrl", required: false },
  { key: "websiteUrl", required: false },
  { key: "headline", required: false },
];

const HEADER_ALIASES: Record<ImportFieldKey, string[]> = {
  fullName: ["full name", "name", "candidate name", "candidate", "nome completo", "nome do candidato", "candidato"],
  firstName: ["first name", "firstname", "first", "given name", "nome", "primeiro nome"],
  lastName: ["last name", "lastname", "last", "surname", "family name", "sobrenome", "ultimo nome"],
  email: ["email", "email address", "e mail", "endereco de e mail", "e mail do candidato"],
  phone: ["phone", "phone number", "mobile", "telephone", "cell", "telefone", "celular", "telefone celular", "telefone 1", "fone", "whatsapp"],
  location: ["location", "city", "address", "cidade", "localizacao", "municipio", "endereco"],
  linkedinUrl: ["linkedin", "linkedin url", "linkedin profile", "perfil linkedin", "perfil do linkedin", "url do linkedin"],
  githubUrl: ["github", "github url", "github profile", "perfil github"],
  websiteUrl: ["website", "website url", "portfolio", "personal site", "site", "site pessoal"],
  headline: ["headline", "current title", "job title", "title", "role", "cargo", "cargo atual", "ultimo cargo"],
};

function normalizeHeader(header: string): string {
  return header
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ");
}

/** Best-effort header → column index mapping for the import field set. */
export function autoMapColumns(
  headers: string[],
): ImportMapping {
  const normalized = headers.map(normalizeHeader);
  const mapping: ImportMapping = {};

  for (const field of IMPORT_FIELDS) {
    const index = normalized.findIndex((header) =>
      HEADER_ALIASES[field.key].includes(header),
    );
    if (index !== -1) {
      mapping[field.key] = index;
    }
  }

  // A lone "Nome" column (Portuguese exports) holds the whole name.
  if (
    mapping.firstName !== undefined &&
    mapping.lastName === undefined &&
    mapping.fullName === undefined
  ) {
    mapping.fullName = mapping.firstName;
    delete mapping.firstName;
  }

  return mapping;
}
