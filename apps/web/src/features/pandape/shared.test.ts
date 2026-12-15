import { describe, expect, it } from "vitest";

import { planPipeline } from "./pipeline";
import {
  distinctFolderNames,
  findPandapeColumns,
  harlyStatusForPandape,
  pandapeDescriptionHtml,
  pandapeStatusKey,
  suggestPandapeStageKind,
} from "./shared";

describe("suggestPandapeStageKind", () => {
  it.each([
    ["Lead", "applied"],
    ["Inscritos", "applied"],
    ["Triagem de currículos", "screening"],
    ["Teste online", "screening"],
    ["PI / Entrevista", "interview"],
    ["Entrevista com gestor", "interview"],
    ["Proposta", "offer"],
    ["Contratados", "hired"],
    ["Admissão", "hired"],
    ["Descartados", "rejected"],
    ["Reprovados", "rejected"],
    ["Avaliação Otimiza", "screening"],
    ["Banco de reserva", "custom"],
  ])("%s → %s", (name, kind) => {
    expect(suggestPandapeStageKind(name)).toBe(kind);
  });
});

describe("vacancy statuses", () => {
  it("imports ended processes closed and everything else as drafts", () => {
    expect([1, 2, 5, 6].map(harlyStatusForPandape)).toEqual(["draft", "draft", "draft", "draft"]);
    expect([3, 4, 7].map(harlyStatusForPandape)).toEqual(["closed", "closed", "closed"]);
    expect(pandapeStatusKey(2)).toBe("published");
    expect(pandapeStatusKey(99)).toBe("unknown");
  });
});

describe("planPipeline", () => {
  it("keeps Pandapé order, moves terminal stages last and uses the confirmed kinds", () => {
    const stages = planPipeline(
      [
        { name: "Contratados", sort: 4 },
        { name: "Inscritos", sort: 1 },
        { name: "Descartados", sort: 5 },
        { name: "PI / Entrevista", sort: 2 },
        { name: "Lead", sort: 0 },
      ],
      { Lead: "custom" },
    );
    expect(stages.map((stage) => [stage.name, stage.kind])).toEqual([
      ["Lead", "custom"],
      ["Inscritos", "applied"],
      ["PI / Entrevista", "interview"],
      ["Contratados", "hired"],
      ["Descartados", "rejected"],
    ]);
  });

  it("adds the stages every job needs and makes names unique", () => {
    const stages = planPipeline(
      [
        { name: "Etapa", sort: 1 },
        { name: "etapa", sort: 2 },
      ],
      { Etapa: "rejected", etapa: "rejected" },
    );
    expect(stages.map((stage) => stage.kind)).toEqual(["applied", "rejected", "rejected", "hired"]);
    expect(new Set(stages.map((stage) => stage.name.toLowerCase())).size).toBe(stages.length);
  });
});

describe("helpers", () => {
  it("lists distinct folder names in first-seen order", () => {
    expect(
      distinctFolderNames([
        [
          { name: "Inscritos", sort: 1 },
          { name: "Contratados", sort: 3 },
        ],
        [
          { name: " Inscritos ", sort: 1 },
          { name: "Entrevista", sort: 2 },
        ],
      ]),
    ).toEqual(["Inscritos", "Entrevista", "Contratados"]);
  });

  it("turns plain text descriptions into paragraphs and keeps HTML", () => {
    expect(pandapeDescriptionHtml("Linha 1\nLinha 2\n\n<Atenção> & cia")).toBe(
      "<p>Linha 1<br>Linha 2</p><p>&lt;Atenção&gt; &amp; cia</p>",
    );
    expect(pandapeDescriptionHtml("<p>Já em HTML</p>")).toBe("<p>Já em HTML</p>");
    expect(pandapeDescriptionHtml(null)).toBe("");
  });

  it("finds process and stage columns", () => {
    expect(findPandapeColumns(["Nome", "Vaga", "Etapa atual"])).toEqual({ vacancy: 1, stage: 2 });
  });
});
