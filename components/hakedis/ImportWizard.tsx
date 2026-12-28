"use client";
import { useMemo, useState } from "react";
import { FileSpreadsheet, Search, Upload } from "lucide-react";
import { ALLOWED_UNITS, formatCents, formatMilli, type HakedisUnit } from "@/lib/hakedis-calc";
import { buildImport, detectHeader, FIELD_LABELS, IMPORT_KINDS, KIND_FIELDS, mappingToTemplate, STATUS_LABELS, templateToMapping, type ExistingPoz, type Field, type ImportKind, type ImportRow, type Mapping, type RowStatus } from "@/lib/hakedis-import";
import { readSpreadsheet, SheetError, type Sheet } from "@/lib/sheet-reader";
import { NumberField, parseNumber, type ImportTemplate, type RunAction } from "./shared";

type Props = {
  kinds: ImportKind[]; initialKind: ImportKind; contractId?: string; reportId?: string; periodLabel?: string; existing: ExistingPoz[]; library: ExistingPoz[];
  currency: string; budgetCents: number; templates: ImportTemplate[]; busy: boolean; run: RunAction; onClose: () => void; onBlank: (kind: ImportKind) => void;
};
const SELECTABLE: RowStatus[] = ["yeni", "degisen"];
const PAGE = 150;

/** Dosya seç → sütunları eşle → süz ve seç → aktar. Dosya bu tarayıcıda okunur; sunucuya yalnız onaylanan satırlar gider. */
export function ImportWizard(props: Props) {
  const { existing, library, currency, templates, busy, run, onClose } = props;
  const [kind, setKind] = useState<ImportKind>(props.initialKind), [fileName, setFileName] = useState(""), [sheets, setSheets] = useState<Sheet[]>([]), [sheetIndex, setSheetIndex] = useState(0);
  const [headerRow, setHeaderRow] = useState(0), [mapping, setMapping] = useState<Mapping>({}), [budget, setBudget] = useState((props.budgetCents / 100).toLocaleString("tr-TR", { minimumFractionDigits: 2 }));
  const [defaultUnit, setDefaultUnit] = useState<HakedisUnit | "">(""), [numberMissing, setNumberMissing] = useState(false), [error, setError] = useState(""), [reading, setReading] = useState(false);
  const [statusFilter, setStatusFilter] = useState<RowStatus | "">(""), [section, setSection] = useState(""), [search, setSearch] = useState(""), [picked, setPicked] = useState<Record<number, boolean>>({}), [limit, setLimit] = useState(PAGE), [templateName, setTemplateName] = useState("");
  const sheet = sheets[sheetIndex], rows = sheet?.rows ?? [];

  function detect(next: Sheet | undefined, nextKind: ImportKind) {
    const found = next ? detectHeader(next.rows, nextKind) : { headerRow: 0, mapping: {} };
    setHeaderRow(found.headerRow); setMapping(found.mapping); setPicked({}); setStatusFilter(""); setSection(""); setLimit(PAGE);
  }
  async function choose(file: File | undefined) {
    if (!file) return;
    setError(""); setReading(true);
    try {
      if (file.size > 8 * 1024 * 1024) throw new SheetError("Dosya en çok 8 MB olabilir.");
      const read = await readSpreadsheet(file.name, await file.arrayBuffer());
      // Kapak sayfası yerine en çok sütunu tanınan sayfa açılır.
      const scores = read.map((item) => Object.keys(detectHeader(item.rows, kind).mapping).length), best = scores.indexOf(Math.max(...scores));
      setSheets(read); setSheetIndex(best); setFileName(file.name); detect(read[best], kind);
    } catch (cause) { setSheets([]); setError(cause instanceof SheetError ? cause.message : "Dosya okunamadı."); } finally { setReading(false); }
  }
  const budgetCents = parseNumber(budget, "money");
  const result = useMemo(() => (sheet && Object.keys(mapping).length ? buildImport({ rows, headerRow, mapping, kind, existing: kind === "kutuphane" ? library : existing, budgetCents: budgetCents ?? 0, defaultUnit, numberMissing }) : null), [sheet, rows, headerRow, mapping, kind, existing, library, budgetCents, defaultUnit, numberMissing]);
  const counts = useMemo(() => { const map: Partial<Record<RowStatus, number>> = {}; for (const row of result?.rows ?? []) map[row.status] = (map[row.status] ?? 0) + 1; return map; }, [result]);
  const sections = useMemo(() => [...new Set((result?.rows ?? []).map((row) => row.section).filter(Boolean))], [result]);
  const isPicked = (row: ImportRow) => SELECTABLE.includes(row.status) && (picked[row.line] ?? true);
  const visible = (result?.rows ?? []).filter((row) => (!statusFilter || row.status === statusFilter) && (!section || row.section === section) && (!search || `${row.pozNo} ${row.description}`.toLocaleLowerCase("tr-TR").includes(search.toLocaleLowerCase("tr-TR"))));
  const chosen = (result?.rows ?? []).filter(isPicked), selectable = visible.filter((row) => SELECTABLE.includes(row.status));
  const blocked = kind === "pursantaj" && (result?.warnings.length ?? 0) > 0;
  const total = chosen.reduce((sum, row) => sum + (row.lineKind === "goturu" ? row.unitPriceCents : Math.round((row.contractQtyMilli * row.unitPriceCents) / 1000)), 0);

  async function submit() {
    const name = fileName || "Dosya";
    const payload = kind === "metraj"
      ? { action: "import_measurements", reportId: props.reportId, fileName: name, rows: chosen.map((row) => ({ boqItemId: row.boqItemId, currentQtyMilli: row.currentQtyMilli, ...(row.note ? { note: row.note } : {}) })) }
      : { action: kind === "kutuphane" ? "save_library" : "import_boq", contractId: props.contractId, fileName: name, rows: chosen.map((row) => ({ pozNo: row.pozNo, description: row.description, unit: row.unit, section: row.section, lineKind: row.lineKind, contractQtyMilli: row.contractQtyMilli, unitPriceCents: row.unitPriceCents })) };
    if (await run(payload, `${chosen.length} satır aktarıldı.${kind === "kutuphane" ? "" : " Gerekirse “Hareketler” bölümünden geri alabilirsiniz."}`)) onClose();
  }

  return <section className="hk-card hk-wizard hk-no-print" aria-label="Dosyadan aktar">
    <div className="hk-card-head"><h2><Upload size={18} aria-hidden="true" /> Dosyadan aktar</h2><button type="button" className="hk-btn" onClick={onClose}>Kapat</button></div>
    <ol className="hk-steps"><li className="on">1. Dosya</li><li className={sheet ? "on" : ""}>2. Sütunlar</li><li className={result ? "on" : ""}>3. Kontrol ve seçim</li><li>4. Aktarım</li></ol>
    <div className="hk-form-grid">
      <label className="hk-field"><span>Ne aktarılacak?</span><select value={kind} onChange={(event) => { const next = event.target.value as ImportKind; setKind(next); detect(sheet, next); }}>{props.kinds.map((item) => <option key={item} value={item}>{IMPORT_KINDS[item]}</option>)}</select></label>
      <label className="hk-field"><span>Excel veya CSV dosyası (en çok 8 MB)</span><input type="file" accept=".xlsx,.csv" disabled={reading} onChange={(event) => void choose(event.target.files?.[0])} /></label>
      <div className="hk-field hk-row-actions"><button type="button" className="hk-btn" onClick={() => props.onBlank(kind)}><FileSpreadsheet size={16} aria-hidden="true" /> Boş şablonu indir</button></div>
    </div>
    <p className="hk-muted">Dosya bu cihazda okunur, sunucuda saklanmaz.{kind === "metraj" && props.periodLabel ? ` Miktarlar ${props.periodLabel} dönemine yazılır.` : ""}</p>
    {reading && <p role="status">Dosya okunuyor…</p>}
    {error && <p role="alert" className="hk-hint uyari">{error}</p>}

    {sheet && <>
      <div className="hk-form-grid">
        <label className="hk-field"><span>Sayfa</span><select value={sheetIndex} onChange={(event) => { const next = Number(event.target.value); setSheetIndex(next); detect(sheets[next], kind); }}>{sheets.map((item, index) => <option key={index} value={index}>{item.name} ({item.rows.length} satır)</option>)}</select></label>
        <label className="hk-field"><span>Başlık satırı</span><select value={headerRow} onChange={(event) => { setHeaderRow(Number(event.target.value)); setPicked({}); }}>{rows.slice(0, 40).map((row, index) => <option key={index} value={index}>{index + 1}: {row.filter((cell) => cell !== null).slice(0, 5).join(" | ").slice(0, 70) || "(boş)"}</option>)}</select></label>
        {templates.some((item) => item.kind === kind) && <label className="hk-field"><span>Kayıtlı sütun şablonu</span><select value="" onChange={(event) => {
          const found = templates.find((item) => item.id === event.target.value), applied = found && templateToMapping(JSON.parse(found.mapping_json) as Record<string, string>, rows);
          if (applied) { setHeaderRow(applied.headerRow); setMapping(applied.mapping); setPicked({}); setError(""); } else if (found) setError("Bu şablonun sütunları dosyada bulunamadı.");
        }}><option value="">Seçin</option>{templates.filter((item) => item.kind === kind).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
      </div>
      {sheet.truncated && <p className="hk-hint uyari">Sayfanın ilk 5.000 satırı okundu; kalanı aktarılmaz.</p>}
      <fieldset className="hk-map"><legend>Sütun eşleme</legend>{KIND_FIELDS[kind].map((field) => <label className="hk-field" key={field}><span>{FIELD_LABELS[field]}</span>
        <select className={mapping[field] === undefined ? "" : "matched"} value={mapping[field] ?? ""} onChange={(event) => { const value = event.target.value; setMapping((old) => { const next = { ...old }; if (value === "") delete next[field]; else next[field as Field] = Number(value); return next; }); setPicked({}); }}>
          <option value="">Yok</option>{Array.from({ length: Math.max(0, ...rows.slice(0, 60).map((row) => row.length)) }, (_, column) => <option key={column} value={column}>{columnName(column)}: {String(rows[headerRow]?.[column] ?? rows[headerRow + 1]?.[column] ?? "").slice(0, 34)}</option>)}
        </select></label>)}</fieldset>
      <div className="hk-form-grid">
        {kind === "pursantaj" && mapping.amount === undefined && <NumberField kind="money" label={`Dağıtılacak götürü bedel (${currency})`} value={budget} onChange={setBudget} />}
        {(kind === "poz" || kind === "kutuphane") && <>
          <label className="hk-field"><span>Boş veya tanınmayan birim</span><select value={defaultUnit} onChange={(event) => setDefaultUnit(event.target.value as HakedisUnit | "")}><option value="">Hatalı say</option>{ALLOWED_UNITS.map((unit) => <option key={unit} value={unit}>{unit} yaz</option>)}</select></label>
          <label className="hk-field hk-check"><input type="checkbox" checked={numberMissing} onChange={(event) => setNumberMissing(event.target.checked)} /><span>Poz no boşsa sıra numarası ver</span></label>
        </>}
        <div className="hk-field hk-row-actions"><input aria-label="Şablon adı" placeholder="Eşlemeyi kaydet: ad" value={templateName} onChange={(event) => setTemplateName(event.target.value)} /><button type="button" className="hk-btn" disabled={busy || templateName.trim().length < 2 || !Object.keys(mapping).length} onClick={async () => { if (await run({ action: "save_import_template", kind, name: templateName, mapping: mappingToTemplate(mapping, rows[headerRow] ?? []) }, "Sütun şablonu firma için kaydedildi.")) setTemplateName(""); }}>Şablonu kaydet</button></div>
      </div>
      {!Object.keys(mapping).length && <p className="hk-hint uyari">Sütunlar tanınamadı. Başlık satırını ve sütunları yukarıdan seçin.</p>}
    </>}

    {result && <>
      {result.warnings.map((text) => <p key={text} className="hk-hint uyari" role="alert">{text}</p>)}
      <div className="hk-chips" role="group" aria-label="Satır durumu">
        <button type="button" aria-pressed={!statusFilter} onClick={() => setStatusFilter("")}>Tümü <b>{result.rows.length}</b></button>
        {(Object.keys(STATUS_LABELS) as RowStatus[]).filter((key) => counts[key]).map((key) => <button type="button" key={key} className={`st-${key}`} aria-pressed={statusFilter === key} onClick={() => { setStatusFilter(key); setLimit(PAGE); }}>{STATUS_LABELS[key]} <b>{counts[key]}</b></button>)}
      </div>
      <div className="hk-filterbar">
        <label className="hk-search"><Search size={16} aria-hidden="true" /><input type="search" aria-label="Satırlarda ara" placeholder="Poz no veya açıklama" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
        {sections.length > 0 && <select aria-label="Bölüm" value={section} onChange={(event) => setSection(event.target.value)}><option value="">Bütün bölümler</option>{sections.map((name) => <option key={name}>{name}</option>)}</select>}
        <button type="button" className="hk-btn" disabled={!selectable.length} onClick={() => setPicked((old) => ({ ...old, ...Object.fromEntries(selectable.map((row) => [row.line, true])) }))}>Görünenleri seç</button>
        <button type="button" className="hk-btn" disabled={!selectable.length} onClick={() => setPicked((old) => ({ ...old, ...Object.fromEntries(selectable.map((row) => [row.line, false])) }))}>Seçimi kaldır</button>
      </div>
      <div className="hk-sheet" role="region" aria-label="Aktarım önizlemesi" tabIndex={0}><table className="hk-table"><thead><tr><th><span className="sr-only">Seç</span></th><th>Satır</th><th>Durum</th><th>Poz no</th><th>Açıklama</th>
        {kind === "metraj" ? <th className="num">Bu dönem</th> : <>{kind !== "pursantaj" && <th>Birim</th>}{kind === "poz" && <th className="num">Miktar</th>}{kind === "pursantaj" && <th className="num">Pursantaj</th>}<th className="num">{kind === "pursantaj" ? "Tutar" : "Birim fiyat"}</th><th>Bölüm</th></>}</tr></thead>
        <tbody>{visible.slice(0, limit).map((row) => <tr key={row.line} className={isPicked(row) ? "" : "dim"}>
          <td><input type="checkbox" aria-label={`${row.line}. satırı seç`} disabled={!SELECTABLE.includes(row.status)} checked={isPicked(row)} onChange={(event) => setPicked((old) => ({ ...old, [row.line]: event.target.checked }))} /></td><td className="num">{row.line}</td>
          <td><span className={`hk-badge st-${row.status}`}>{STATUS_LABELS[row.status]}</span>{(row.problems.length > 0 || row.change) && <small className="hk-why">{row.problems.join("; ") || row.change}</small>}</td><td><b>{row.pozNo || "—"}</b></td><td>{row.description}</td>
          {kind === "metraj" ? <td className="num">{formatMilli(row.currentQtyMilli)} {row.unit}</td> : <>{kind !== "pursantaj" && <td>{row.unit}</td>}{kind === "poz" && <td className="num">{formatMilli(row.contractQtyMilli)}</td>}{kind === "pursantaj" && <td className="num">%{formatMilli(row.weightMilli)}</td>}<td className="num">{formatCents(row.unitPriceCents, currency)}</td><td>{row.section}</td></>}
        </tr>)}</tbody></table></div>
      {visible.length > limit && <button type="button" className="hk-btn" onClick={() => setLimit((value) => value + 500)}>{visible.length - limit} satır daha göster</button>}
      {result.skipped.length > 0 && <details className="hk-details"><summary>Ayıklanan {result.skipped.length} satır (toplam, bölüm başlığı, boş)</summary><ul>{result.skipped.slice(0, 100).map((row) => <li key={row.line}>{row.line}. satır: {row.reason}</li>)}</ul></details>}
      <div className="hk-savebar"><span><b>{chosen.length} satır aktarılacak</b>{kind === "poz" || kind === "pursantaj" ? ` · toplam ${formatCents(total, currency)}` : ""}{(counts.hatali ?? 0) + (counts.yinelenen ?? 0) + (counts.kilitli ?? 0) > 0 ? ` · ${(counts.hatali ?? 0) + (counts.yinelenen ?? 0) + (counts.kilitli ?? 0)} satır sorunlu olduğu için dışarıda` : ""}</span>
        <button type="button" className="hk-btn hk-btn-primary" disabled={busy || !chosen.length || blocked || chosen.length > 2000} onClick={() => void submit()}>{busy ? "Aktarılıyor…" : "Onayla ve aktar"}</button></div>
      {chosen.length > 2000 && <p className="hk-hint uyari">Tek aktarımda en çok 2.000 satır seçilebilir. Bölüm süzgeciyle parça parça aktarın.</p>}
    </>}
  </section>;
}
const columnName = (index: number) => (index >= 26 ? String.fromCharCode(64 + Math.floor(index / 26)) : "") + String.fromCharCode(65 + (index % 26));
