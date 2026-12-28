// .xlsx ve .csv okuyucu. Tarayıcıda çalışır; dosya sunucuya gönderilmez. Yalnız hücre değerleri okunur,
// makro, dış bağlantı ve formül çalıştırılmaz (formülün dosyada kayıtlı sonucu alınır).
export type Cell = string | number | null;
export type Sheet = { name: string; rows: Cell[][]; truncated: boolean };
export class SheetError extends Error {}

export const MAX_FILE_BYTES = 8 * 1024 * 1024;
export const MAX_SHEET_ROWS = 5000;
const MAX_COLUMNS = 60, MAX_PART_BYTES = 40 * 1024 * 1024, MAX_ENTRIES = 2000, MAX_SHEETS = 50;

/** Sıkıştırılmış parçayı açar; açılan boyut sınırı aşarsa durur (zip bombası). */
async function inflate(bytes: Uint8Array, budget: { left: number }): Promise<Uint8Array> {
  const reader = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length; budget.left -= value.length;
    if (size > MAX_PART_BYTES || budget.left < 0) { await reader.cancel().catch(() => undefined); throw new SheetError("Dosyanın açılmış boyutu sınırı aşıyor. Yalnız gerekli sayfayı içeren daha küçük bir dosya yükleyin."); }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) { out.set(chunk, at); at += chunk.length; }
  return out;
}

async function openZip(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i -= 1) if (view.getUint32(i, true) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new SheetError("Dosya bozuk veya eksik; Excel'de açıp .xlsx olarak yeniden kaydedin.");
  const count = view.getUint16(end + 10, true);
  if (count > MAX_ENTRIES) throw new SheetError("Dosyanın iç yapısı beklenenden büyük; okunmadı.");
  const entries = new Map<string, { offset: number; size: number; method: number }>(), decoder = new TextDecoder();
  let at = view.getUint32(end + 16, true);
  for (let i = 0; i < count; i += 1) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50) throw new SheetError("Dosya bozuk; okunamadı.");
    if (view.getUint16(at + 8, true) & 1) throw new SheetError("Dosya parola korumalı. Parolasını kaldırıp yeniden yükleyin.");
    const nameLength = view.getUint16(at + 28, true), next = at + 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    entries.set(decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength)).replace(/^\//, ""), { method: view.getUint16(at + 10, true), size: view.getUint32(at + 20, true), offset: view.getUint32(at + 42, true) });
    at = next;
  }
  const budget = { left: 80 * 1024 * 1024 };
  return async (name: string): Promise<string | null> => {
    const entry = entries.get(name);
    if (!entry) return null;
    if (entry.offset + 30 > bytes.length || view.getUint32(entry.offset, true) !== 0x04034b50) throw new SheetError("Dosya bozuk; okunamadı.");
    const start = entry.offset + 30 + view.getUint16(entry.offset + 26, true) + view.getUint16(entry.offset + 28, true), raw = bytes.subarray(start, start + entry.size);
    if (entry.method !== 0 && entry.method !== 8) throw new SheetError("Dosyanın sıkıştırma biçimi desteklenmiyor.");
    return decoder.decode(entry.method === 8 ? await inflate(raw, budget) : raw);
  };
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unescape = (text: string) => text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|\w{2,4});/gi, (all, code: string) => {
  if (code[0] !== "#") return ENTITIES[code] ?? all;
  const point = code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : Number(code.slice(1));
  return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : "";
});
const attr = (tag: string, name: string) => { const found = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag); return found ? unescape(found[1]) : null; };
/** Etiketleri sırayla gezer; iç içe arama yapmadığı için bozuk dosyada da doğrusal sürede biter. */
function* blocks(xml: string, tag: string): Generator<[string, string]> {
  let at = 0;
  for (;;) {
    const open = xml.indexOf(`<${tag}`, at);
    if (open < 0) return;
    const after = xml[open + tag.length + 1];
    if (after !== " " && after !== ">" && after !== "/" && after !== "\n" && after !== "\r" && after !== "\t") { at = open + tag.length + 1; continue; }
    const close = xml.indexOf(">", open);
    if (close < 0) return;
    if (xml[close - 1] === "/") { yield [xml.slice(open + tag.length + 1, close - 1), ""]; at = close + 1; continue; }
    const end = xml.indexOf(`</${tag}>`, close);
    if (end < 0) return;
    yield [xml.slice(open + tag.length + 1, close), xml.slice(close + 1, end)];
    at = end + tag.length + 3;
  }
}
const plain = (xml: string) => { let text = ""; for (const [, body] of blocks(xml.replace(/<rPh[\s\S]*?<\/rPh>/g, ""), "t")) text += unescape(body); return text; };
function position(ref: string): [number, number] | null {
  const found = /^([A-Z]{1,3})(\d{1,7})$/.exec(ref);
  if (!found) return null;
  let column = 0;
  for (const letter of found[1]) column = column * 26 + letter.charCodeAt(0) - 64;
  return [Number(found[2]) - 1, column - 1];
}

async function readXlsx(bytes: Uint8Array): Promise<Sheet[]> {
  const read = await openZip(bytes);
  const strip = (xml: string | null) => (xml ?? "").replace(/<(\/?)(?:x|main|ns\d):/g, "<$1");
  const book = strip(await read("xl/workbook.xml"));
  if (!book) throw new SheetError("Bu dosya bir Excel çalışma kitabı değil.");
  const targets = new Map([...blocks(strip(await read("xl/_rels/workbook.xml.rels")), "Relationship")].map(([tag]) => [attr(tag, "Id"), attr(tag, "Target")]));
  const strings = [...blocks(strip(await read("xl/sharedStrings.xml")), "si")].map(([, body]) => plain(body));
  const sheets: Sheet[] = [];
  for (const [tag] of [...blocks(book, "sheet")].slice(0, MAX_SHEETS)) {
    if (/hidden/i.test(attr(tag, "state") ?? "")) continue;
    const target = (targets.get(attr(tag, "r:id")) ?? "").replace(/^\//, "").replace(/^xl\//, "");
    const xml = strip(target ? await read(`xl/${target}`) : null);
    if (!xml) continue;
    const rows: Cell[][] = [];
    let truncated = false, fallbackRow = -1;
    for (const [rowTag, body] of blocks(xml, "row")) {
      const index = Number(attr(rowTag, "r") ?? fallbackRow + 2) - 1;
      fallbackRow = index;
      if (!(index >= 0) || index >= MAX_SHEET_ROWS) { truncated ||= index >= MAX_SHEET_ROWS && body.includes("<v"); if (index >= MAX_SHEET_ROWS) break; continue; }
      const cells: Cell[] = [];
      let column = -1;
      for (const [cellTag, inner] of blocks(body, "c")) {
        column = position(attr(cellTag, "r") ?? "")?.[1] ?? column + 1;
        if (column >= MAX_COLUMNS) break;
        const type = attr(cellTag, "t"), raw = blocks(inner, "v").next().value?.[1];
        let value: Cell = null;
        if (type === "inlineStr") value = plain(inner);
        else if (raw === undefined) value = null;
        else if (type === "s") value = strings[Number(raw)] ?? null;
        else if (type === "str") value = unescape(raw);
        else if (type === "e") value = unescape(raw);
        else if (type === "b") value = raw === "1" ? "Evet" : "Hayır";
        else { const number = Number(raw); value = Number.isFinite(number) ? number : unescape(raw); }
        cells[column] = typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 500) || null : value;
      }
      rows[index] = Array.from(cells, (cell) => cell ?? null);
    }
    for (let i = 0; i < rows.length; i += 1) rows[i] ??= [];
    // Dikey birleşik hücrenin değeri yalnız ilk satırdadır; altındaki satırlar da aynı değeri taşır.
    for (const [merge] of [...blocks(xml, "mergeCell")].slice(0, 5000)) {
      const [from, to] = (attr(merge, "ref") ?? "").split(":").map(position);
      if (!from || !to || from[1] !== to[1] || typeof rows[from[0]]?.[from[1]] !== "string") continue;
      for (let r = from[0] + 1; r <= Math.min(to[0], rows.length - 1); r += 1) { while (rows[r].length <= from[1]) rows[r].push(null); rows[r][from[1]] ??= rows[from[0]][from[1]]; }
    }
    sheets.push({ name: (attr(tag, "name") ?? `Sayfa ${sheets.length + 1}`).slice(0, 80), rows, truncated });
  }
  return sheets;
}

export function parseCsv(text: string): Cell[][] {
  const head = text.slice(0, 5000).split(/\r?\n/).slice(0, 10).join("\n");
  const separator = [";", "\t", ","].map((mark) => [mark, head.split(mark).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const rows: Cell[][] = [];
  let row: Cell[] = [], cell = "", quoted = false;
  const push = () => { if (row.length < MAX_COLUMNS) row.push(cell.replace(/\s+/g, " ").trim().slice(0, 500) || null); cell = ""; };
  for (let i = 0; i < text.length && rows.length <= MAX_SHEET_ROWS; i += 1) {
    const mark = text[i];
    if (quoted) { if (mark !== '"') cell += mark; else if (text[i + 1] === '"') { cell += '"'; i += 1; } else quoted = false; }
    else if (mark === '"' && !cell.trim()) { quoted = true; cell = ""; }
    else if (mark === separator) push();
    else if (mark === "\n") { push(); rows.push(row); row = []; }
    else if (mark !== "\r") cell += mark;
  }
  if (cell || row.length) { push(); rows.push(row); }
  return rows;
}

export async function readSpreadsheet(name: string, buffer: ArrayBuffer): Promise<Sheet[]> {
  const bytes = new Uint8Array(buffer);
  if (!bytes.length) throw new SheetError("Dosya boş.");
  if (bytes.length > MAX_FILE_BYTES) throw new SheetError("Dosya en çok 8 MB olabilir.");
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) throw new SheetError("Dosya parola korumalı veya eski .xls biçiminde. Excel'de açıp parolasız .xlsx olarak kaydedin.");
  let sheets: Sheet[];
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    try { sheets = await readXlsx(bytes); } catch (error) { throw error instanceof SheetError ? error : new SheetError("Dosya bozuk; Excel'de açıp .xlsx olarak yeniden kaydedin."); }
  } else if (/\.(csv|txt|tsv)$/i.test(name)) {
    if (bytes.subarray(0, 4000).includes(0)) throw new SheetError("Dosya metin içermiyor. CSV veya .xlsx yükleyin.");
    let text: string;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { text = new TextDecoder("windows-1254").decode(bytes); }
    const rows = parseCsv(text.replace(/^\ufeff/, ""));
    sheets = [{ name: "CSV", rows: rows.slice(0, MAX_SHEET_ROWS), truncated: rows.length > MAX_SHEET_ROWS }];
  } else throw new SheetError("Desteklenen dosya türleri: .xlsx ve .csv.");
  sheets = sheets.filter((sheet) => sheet.rows.some((row) => row.some((cell) => cell !== null)));
  if (!sheets.length) throw new SheetError("Dosyada dolu sayfa bulunamadı.");
  return sheets;
}
