/**
 * A small, dependency-free reader for the first worksheet of an .xlsx file,
 * enough to import a spreadsheet export (Pandapé, Excel) as rows of text.
 *
 * It reads the ZIP central directory, inflates the few parts it needs with
 * the platform's `DecompressionStream("deflate-raw")` (browsers and Node 18+)
 * and pulls cell text out of the sheet XML. Formulas, styles and dates are not
 * interpreted: a cell becomes its stored text (dates stay as Excel serials).
 * Browser-safe and server-safe; no DOM APIs.
 */

export class XlsxReadError extends Error {
  constructor(
    readonly code: "notXlsx" | "unsupported" | "tooLarge" | "noSheet",
  ) {
    super(code);
    this.name = "XlsxReadError";
  }
}

/** Upper bound for any single inflated part, against zip bombs. */
const MAX_PART_BYTES = 50 * 1024 * 1024;

type ZipEntry = {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
};

function readEntries(view: DataView): Map<string, ZipEntry> {
  // End of central directory: signature 0x06054b50, at least 22 bytes from the
  // end, possibly followed by a comment of up to 65535 bytes.
  let eocd = -1;
  for (let i = view.byteLength - 22; i >= Math.max(0, view.byteLength - 22 - 65_535); i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new XlsxReadError("notXlsx");
  const count = view.getUint16(eocd + 10, true);
  const directoryOffset = view.getUint32(eocd + 16, true);
  if (count === 0xffff || directoryOffset === 0xffffffff) throw new XlsxReadError("unsupported");

  const decoder = new TextDecoder();
  const entries = new Map<string, ZipEntry>();
  let offset = directoryOffset;
  for (let index = 0; index < count; index += 1) {
    if (offset + 46 > view.byteLength || view.getUint32(offset, true) !== 0x02014b50) {
      throw new XlsxReadError("notXlsx");
    }
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const uncompressedSize = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const localHeaderOffset = view.getUint32(offset + 42, true);
    const name = decoder.decode(
      new Uint8Array(view.buffer, view.byteOffset + offset + 46, nameLength),
    );
    entries.set(name, { name, method, compressedSize, uncompressedSize, localHeaderOffset });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

async function inflateRaw(data: Uint8Array, limit: number): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw new XlsxReadError("tooLarge");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let position = 0;
  for (const chunk of chunks) {
    out.set(chunk, position);
    position += chunk.byteLength;
  }
  return out;
}

async function readPart(
  view: DataView,
  entries: Map<string, ZipEntry>,
  name: string,
): Promise<string | null> {
  const entry = entries.get(name);
  if (!entry) return null;
  if (entry.uncompressedSize > MAX_PART_BYTES) throw new XlsxReadError("tooLarge");
  const header = entry.localHeaderOffset;
  if (header + 30 > view.byteLength || view.getUint32(header, true) !== 0x04034b50) {
    throw new XlsxReadError("notXlsx");
  }
  const start = header + 30 + view.getUint16(header + 26, true) + view.getUint16(header + 28, true);
  if (start + entry.compressedSize > view.byteLength) throw new XlsxReadError("notXlsx");
  const raw = new Uint8Array(view.buffer, view.byteOffset + start, entry.compressedSize);
  let bytes: Uint8Array;
  if (entry.method === 0) bytes = raw;
  else if (entry.method === 8) bytes = await inflateRaw(raw, MAX_PART_BYTES);
  else throw new XlsxReadError("unsupported");
  return new TextDecoder().decode(bytes);
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

export function decodeXmlText(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (match, entity: string) => {
    if (entity.startsWith("#x")) return safeCodePoint(Number.parseInt(entity.slice(2), 16), match);
    if (entity.startsWith("#")) return safeCodePoint(Number.parseInt(entity.slice(1), 10), match);
    return ENTITIES[entity] ?? match;
  });
}

function safeCodePoint(code: number, fallback: string): string {
  return Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : fallback;
}

/** Text of a shared-string or inline-string item: its <t> runs, minus phonetic hints. */
function itemText(xml: string): string {
  const withoutPhonetics = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "");
  let text = "";
  for (const match of withoutPhonetics.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) {
    text += decodeXmlText(match[1] ?? "");
  }
  return text;
}

function attribute(attributes: string, name: string): string | null {
  const match = new RegExp(`\\b${name}="([^"]*)"`).exec(attributes);
  return match ? decodeXmlText(match[1] ?? "") : null;
}

/** "B12" → 1 (zero-based column index). */
export function columnIndex(reference: string): number {
  const letters = /^[A-Z]+/.exec(reference.toUpperCase())?.[0] ?? "";
  let index = 0;
  for (const letter of letters) index = index * 26 + (letter.charCodeAt(0) - 64);
  return index - 1;
}

/** Resolves the first sheet's part name from the workbook and its relationships. */
function firstSheetPath(workbook: string | null, relationships: string | null): string {
  const fallback = "xl/worksheets/sheet1.xml";
  if (!workbook || !relationships) return fallback;
  const sheet = /<sheet\b([^>]*)\/?>/.exec(workbook);
  const relationId = sheet ? attribute(sheet[1] ?? "", "r:id") : null;
  if (!relationId) return fallback;
  for (const match of relationships.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const attrs = match[1] ?? "";
    if (attribute(attrs, "Id") !== relationId) continue;
    const target = attribute(attrs, "Target");
    if (!target) return fallback;
    if (target.startsWith("/")) return target.slice(1);
    return target.startsWith("xl/") ? target : `xl/${target}`;
  }
  return fallback;
}

/**
 * The first worksheet as rows of cell text. Empty trailing cells are dropped;
 * gaps between cells become empty strings so columns stay aligned.
 */
export async function readXlsxFirstSheet(data: ArrayBuffer): Promise<string[][]> {
  const view = new DataView(data);
  if (view.byteLength < 22 || view.getUint32(0, true) !== 0x04034b50) {
    throw new XlsxReadError("notXlsx");
  }
  const entries = readEntries(view);
  const [workbook, relationships, shared] = await Promise.all([
    readPart(view, entries, "xl/workbook.xml"),
    readPart(view, entries, "xl/_rels/workbook.xml.rels"),
    readPart(view, entries, "xl/sharedStrings.xml"),
  ]);
  if (!workbook) throw new XlsxReadError("notXlsx");
  const sheet = await readPart(view, entries, firstSheetPath(workbook, relationships));
  if (sheet === null) throw new XlsxReadError("noSheet");

  const sharedStrings: string[] = [];
  if (shared) {
    for (const match of shared.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>|<si\b[^>]*\/>/g)) {
      sharedStrings.push(itemText(match[1] ?? ""));
    }
  }

  const rows: string[][] = [];
  for (const rowMatch of sheet.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>|<row\b([^>]*)\/>/g)) {
    const rowNumber = Number(attribute(rowMatch[1] ?? rowMatch[3] ?? "", "r"));
    const cells: string[] = [];
    let nextColumn = 0;
    for (const cellMatch of (rowMatch[2] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cellMatch[1] ?? "";
      const body = cellMatch[2] ?? "";
      const reference = attribute(attrs, "r");
      const column = reference ? columnIndex(reference) : nextColumn;
      nextColumn = column + 1;
      const type = attribute(attrs, "t");
      let value = "";
      if (type === "inlineStr") {
        value = itemText(/<is\b[^>]*>([\s\S]*?)<\/is>/.exec(body)?.[1] ?? "");
      } else {
        const raw = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body)?.[1];
        if (raw !== undefined) {
          const text = decodeXmlText(raw);
          value = type === "s" ? (sharedStrings[Number(text)] ?? "") : type === "b" ? (text === "1" ? "TRUE" : "FALSE") : text;
        }
      }
      while (cells.length < column) cells.push("");
      cells[column] = value;
    }
    // Keep row positions: rows the sheet skips become empty rows.
    if (Number.isInteger(rowNumber) && rowNumber > rows.length + 1) {
      while (rows.length < rowNumber - 1) rows.push([]);
    }
    rows.push(cells);
  }
  return rows;
}

/** True when the file looks like an .xlsx by name or type. */
export function isXlsxFile(file: { name: string; type?: string }): boolean {
  return (
    /\.xlsx$/i.test(file.name) ||
    file.type === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  );
}
