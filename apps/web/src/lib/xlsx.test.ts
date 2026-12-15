import { describe, expect, it } from "vitest";

import { columnIndex, decodeXmlText, readXlsxFirstSheet, XlsxReadError } from "./xlsx";

async function deflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Builds a ZIP archive (CRC left at 0; the reader does not check it). */
async function zip(files: Record<string, string>, compress: boolean): Promise<ArrayBuffer> {
  const encoder = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBytes = encoder.encode(name);
    const raw = encoder.encode(content);
    const data = compress ? await deflateRaw(raw) : raw;
    const local = new Uint8Array(30 + nameBytes.length + data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(8, compress ? 8 : 0, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, raw.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.length);
    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(10, compress ? 8 : 0, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, raw.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }
  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, centrals.length, true);
  ev.setUint16(10, centrals.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  return await new Blob([...locals, ...centrals, end].map((part) => part as BlobPart)).arrayBuffer();
}

const WORKBOOK = `<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Candidatos" sheetId="1" r:id="rId1"/></sheets></workbook>`;
const RELS = `<?xml version="1.0"?><Relationships><Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/></Relationships>`;
const SHARED = `<sst><si><t>Nome</t></si><si><t>E-mail</t></si><si><r><t>Ana</t></r><r><t xml:space="preserve"> Exemplo</t></r></si><si><t>ana@example.test</t></si><si><t>Vaga &amp; Etapa</t></si></sst>`;
const SHEET = `<worksheet><sheetData>
<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="D1" t="s"><v>4</v></c></row>
<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" t="s"><v>3</v></c><c r="C2"><v>42</v></c><c r="D2" t="inlineStr"><is><t>Inscritos</t></is></c></row>
<row r="4"><c r="A4" t="b"><v>1</v></c></row>
</sheetData></worksheet>`;

describe("readXlsxFirstSheet", () => {
  for (const compress of [false, true]) {
    it(`reads shared, inline, numeric and boolean cells (${compress ? "deflated" : "stored"})`, async () => {
      const file = await zip(
        {
          "xl/workbook.xml": WORKBOOK,
          "xl/_rels/workbook.xml.rels": RELS,
          "xl/sharedStrings.xml": SHARED,
          "xl/worksheets/sheet1.xml": SHEET,
        },
        compress,
      );
      expect(await readXlsxFirstSheet(file)).toEqual([
        ["Nome", "E-mail", "", "Vaga & Etapa"],
        ["Ana Exemplo", "ana@example.test", "42", "Inscritos"],
        [],
        ["TRUE"],
      ]);
    });
  }

  it("refuses files that are not xlsx", async () => {
    await expect(readXlsxFirstSheet(new TextEncoder().encode("nome,email\n").buffer as ArrayBuffer)).rejects.toBeInstanceOf(XlsxReadError);
    const noWorkbook = await zip({ "hello.txt": "hi" }, false);
    await expect(readXlsxFirstSheet(noWorkbook)).rejects.toMatchObject({ code: "notXlsx" });
  });
});

describe("xlsx helpers", () => {
  it("maps column letters and decodes entities", () => {
    expect(columnIndex("A1")).toBe(0);
    expect(columnIndex("Z9")).toBe(25);
    expect(columnIndex("AA3")).toBe(26);
    expect(decodeXmlText("a &lt;b&gt; &#233; &#xE9; &unknown;")).toBe("a <b> é é &unknown;");
  });
});
