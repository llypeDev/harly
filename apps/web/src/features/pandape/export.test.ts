import { describe, expect, it } from "vitest";

import { prepareCandidateImport } from "@/features/candidates/import/candidate-import";
import { importRowSchema, stagedImportValues } from "@/features/candidates/import/rows";

import {
  decodeExportFile,
  isPandapeExport,
  pandapeDate,
  pandapeExportColumns,
  pandapePhone,
  pandapeRowValues,
  pandapeSourceKey,
  pandapeVacancyIds,
} from "./export";

const HEADER = [
  "Data da candidatura",
  "Nome",
  "Sobrenome",
  "CPF",
  "Data de nascimento",
  "Sexo",
  "Telefone",
  "Celular",
  "E-mail",
  "Cidade",
  "Endereço",
  "CEP",
  "Idiomas",
  "Formação",
  "Experiência profissional",
  "Origem da candidatura",
  "Histórico de candidatura na empresa",
];

// Synthetic row: no real person.
const ROW = [
  "03/11/2026",
  "Ana",
  "Exemplo",
  "000.000.000-00",
  "01/01/2000",
  "Feminino",
  "51-33334444",
  "51-999998888",
  "ana@example.test",
  "Porto Alegre",
  "Rua Exemplo, 100",
  "90000-000",
  "Inglês (Intermediário) | Português (Nativo)",
  "Escola Exemplo. Ensino Médio. Concluído | Universidade Exemplo. Ensino Superior Administração. Cursando",
  "Vendedora - Loja Exemplo. Vendas. R$ 2.000 | Caixa. Atendimento",
  "Origem:Linkedin Jobs",
  "1234567 - Vendedor(a)\t\t2345678 - Caixa\t\t",
];

function csv(rows: string[][]): string {
  return rows.map((row) => row.map((value) => `"${value.replace(/"/g, '""')}"`).join(",")).join("\r\n");
}

function utf16le(text: string, bom = false): ArrayBuffer {
  const bytes = new Uint8Array((bom ? 2 : 0) + text.length * 2);
  if (bom) bytes.set([0xff, 0xfe]);
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    bytes[(bom ? 2 : 0) + index * 2] = code & 0xff;
    bytes[(bom ? 2 : 0) + index * 2 + 1] = code >> 8;
  }
  return bytes.buffer;
}

describe("decodeExportFile", () => {
  it("reads UTF-16LE without a byte order mark, as Pandapé writes it", () => {
    const text = csv([HEADER, ROW]);
    expect(decodeExportFile(utf16le(text))).toBe(text);
    expect(decodeExportFile(utf16le(text, true))).toBe(text);
  });

  it("reads UTF-8 and falls back to Windows-1252", () => {
    const utf8 = new TextEncoder().encode("﻿Nome,Formação");
    expect(decodeExportFile(utf8.buffer as ArrayBuffer)).toBe("Nome,Formação");
    const latin = new Uint8Array([0x46, 0x6f, 0x72, 0x6d, 0x61, 0xe7, 0xe3, 0x6f]);
    expect(decodeExportFile(latin.buffer)).toBe("Formação");
  });
});

describe("Pandapé export rows", () => {
  const prepared = prepareCandidateImport(decodeExportFile(utf16le(csv([HEADER, ROW]))));
  if ("error" in prepared) throw new Error("prepare failed");
  const columns = pandapeExportColumns(prepared.headers);
  const values = pandapeRowValues(prepared.dataRows[0]!, columns);

  it("recognizes the export", () => {
    expect(isPandapeExport(prepared.headers)).toBe(true);
    expect(isPandapeExport(["Name", "Email"])).toBe(false);
  });

  it("maps the profile and leaves sensitive columns out", () => {
    expect(values).toMatchObject({
      firstName: "Ana",
      lastName: "Exemplo",
      email: "ana@example.test",
      phone: "+55 51 999998888",
      location: "Porto Alegre",
      address: "Rua Exemplo, 100, CEP 90000-000",
      "meta:appliedAt": "2026-11-03",
      "meta:source": "linkedin",
      "meta:vacancies": "1234567,2345678",
    });
    const all = JSON.stringify(values);
    expect(all).not.toContain("000.000.000-00");
    expect(all).not.toContain("2000-01-01");
    expect(all).not.toContain("Feminino");
  });

  it("parses languages, education and experience without the salary", () => {
    expect(JSON.parse(values.skills!)).toEqual(["Inglês (Intermediário)", "Português (Nativo)"]);
    const education = JSON.parse(values.educationEntries!);
    expect(education[1]).toMatchObject({
      school: "Universidade Exemplo",
      degree: "Ensino Superior Administração",
      description: "Cursando",
    });
    const experience = JSON.parse(values.experienceEntries!);
    expect(experience[0]).toMatchObject({ title: "Vendedora - Loja Exemplo", description: "Vendas" });
    expect(values.experienceEntries).not.toContain("R$");
  });

  it("survives staging and validates as an import row", () => {
    const staged = stagedImportValues(values);
    expect(staged["meta:vacancies"]).toBe("1234567,2345678");
    expect(staged["meta:jobs"]).toBeUndefined();
    const parsed = importRowSchema.safeParse(staged);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.educationEntries).toHaveLength(2);
      expect(parsed.data.address).toBe("Rua Exemplo, 100, CEP 90000-000");
    }
  });

  it("never lets the browser set the routed jobs", () => {
    expect(stagedImportValues({ ...values, "meta:jobs": "00000000-0000-0000-0000-000000000000" })["meta:jobs"]).toBeUndefined();
  });
});

describe("field helpers", () => {
  it("maps origins to Harly sources", () => {
    expect(pandapeSourceKey("Origem:Infojobs")).toBe("infojobs");
    expect(pandapeSourceKey("Origem:Indeed")).toBe("indeed");
    expect(pandapeSourceKey("Origem:GoogleForJobs")).toBe("google");
    expect(pandapeSourceKey("Origem:Talent.com")).toBe("talentcom");
    expect(pandapeSourceKey("Origem:Pandapé")).toBe("career_page");
    expect(pandapeSourceKey("Origem:Inscrição espontânea")).toBe("career_page");
    expect(pandapeSourceKey("Registrado por:Recrutadora Exemplo")).toBe("manual");
    expect(pandapeSourceKey("")).toBeNull();
  });

  it("reads dates, phones and process history", () => {
    expect(pandapeDate("31/12/2026")).toBe("2026-12-31");
    expect(pandapeDate("31/02/2026")).toBeNull();
    expect(pandapePhone("+1-5551234567")).toBe("+1 5551234567");
    expect(pandapeVacancyIds("123456 - A\t\t123456 - A\t\t7654321 - B")).toEqual(["123456", "7654321"]);
    expect(pandapeVacancyIds("")).toEqual([]);
  });
});
