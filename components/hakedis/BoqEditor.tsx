"use client";
import { useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, BookOpen, Plus, Search, Upload } from "lucide-react";
import { ALLOWED_UNITS, boqAmountCents, formatCents, formatMilli, FULL_PROGRESS_MILLI, LINE_KIND_LABELS, LINE_KINDS, type LineKind } from "@/lib/hakedis-calc";
import type { TypeInfo } from "@/lib/hakedis-types";
import { readUnit } from "@/lib/hakedis-import";
import { centsToInput, milliToInput } from "@/lib/money-input";
import { Empty, gridProps, NumberField, parseNumber, type BoqRow, type ContractRow, type RunAction } from "./shared";

type Draft = { key: string; id?: string; pozNo: string; description: string; section: string; lineKind: LineKind; unit: string; qty: string; price: string; locked: boolean };
type LibraryRow = { id: string; poz_no: string; description: string; unit: string; section: string; unit_price_cents: number };
type Props = { contract: ContractRow; items: BoqRow[]; info: TypeInfo; canEdit: boolean; busy: boolean; run: RunAction; fetcher: (path: string) => Promise<Response>; onImport: () => void };
const toDraft = (item: BoqRow): Draft => ({ key: item.id, id: item.id, pozNo: item.poz_no, description: item.description, section: item.section ?? "", lineKind: item.line_kind ?? "birim", unit: item.unit, qty: milliToInput(item.contract_qty_milli), price: centsToInput(item.unit_price_cents), locked: Boolean(item.locked) });
const PAGE = 150;
let serial = 0;

/** Pozlar Excel gibi doğrudan tabloda düzenlenir; değişenler tek işlemde kaydedilir. */
export function BoqEditor({ contract, items, info, canEdit, busy, run, fetcher, onImport }: Props) {
  const [edits, setEdits] = useState<Record<string, Draft>>({}), [fresh, setFresh] = useState<Draft[]>([]), [search, setSearch] = useState(""), [section, setSection] = useState(""), [picked, setPicked] = useState<string[]>([]);
  const [limit, setLimit] = useState(PAGE), [bulkSection, setBulkSection] = useState(""), [bulkPct, setBulkPct] = useState(""), [library, setLibrary] = useState<LibraryRow[] | null>(null), [term, setTerm] = useState("");
  const currency = contract.currency, isEditable = canEdit && contract.status === "aktif";
  useEffect(() => { setEdits({}); setFresh([]); setPicked([]); }, [contract.id, contract.boq_version]);
  const sections = useMemo(() => [...new Set(items.map((item) => item.section ?? "").filter(Boolean))], [items]);
  const wanted = search.toLocaleLowerCase("tr-TR");
  const shown = items.filter((item) => (!section || item.section === section) && (!wanted || `${item.poz_no} ${item.description}`.toLocaleLowerCase("tr-TR").includes(wanted)));
  const page = [...shown.slice(0, limit).map((item) => edits[item.id] ?? toDraft(item)), ...fresh];
  const changed = [...Object.values(edits), ...fresh.filter((row) => row.pozNo || row.description)];
  const amount = (row: Draft) => { const price = parseNumber(row.price, "money"), qty = row.lineKind === "goturu" ? FULL_PROGRESS_MILLI : parseNumber(row.qty, "qty"); if (price === null || qty === null || price < 0 || qty < 0) return null; try { return boqAmountCents({ contract_qty_milli: qty, unit_price_cents: price, line_kind: row.lineKind }); } catch { return null; } };
  const invalid = changed.filter((row) => amount(row) === null || !row.pozNo.trim() || !row.description.trim());
  const total = items.reduce((sum, item) => sum + (edits[item.id] ? amount(edits[item.id]) ?? 0 : boqAmountCents(item)), 0) + fresh.reduce((sum, row) => sum + (amount(row) ?? 0), 0);

  const blank = (patch: Partial<Draft> = {}): Draft => ({ key: `yeni-${++serial}`, pozNo: "", description: "", section, lineKind: info.line, unit: info.units[0], qty: "", price: "", locked: false, ...patch });
  const update = (row: Draft, patch: Partial<Draft>) => { const next = { ...row, ...patch }; if (row.id) setEdits((old) => ({ ...old, [row.id!]: next })); else setFresh((old) => old.map((item) => (item.key === row.key ? next : item))); };
  const FIELDS = ["pozNo", "description", "section", "lineKind", "unit", "qty", "price"] as const;
  function paste(startRow: number, startColumn: number, cells: string[][]) {
    const nextEdits = { ...edits }, nextFresh = [...fresh], existing = shown.slice(0, limit);
    cells.forEach((line, offset) => {
      const index = startRow + offset, item = existing[index], row = item ? nextEdits[item.id] ?? toDraft(item) : nextFresh[index - existing.length] ?? blank();
      const patch: Partial<Draft> = {};
      line.forEach((text, at) => {
        const field = FIELDS[startColumn + at];
        if (!field || (row.locked && field !== "section")) return;
        if (field === "unit") patch.unit = readUnit(text) ?? row.unit;
        else if (field === "lineKind") patch.lineKind = LINE_KINDS.find((kind) => LINE_KIND_LABELS[kind] === text || kind === text) ?? row.lineKind;
        else patch[field] = text;
      });
      const next = { ...row, ...patch };
      if (item) nextEdits[item.id] = next; else nextFresh[index - existing.length] = next;
    });
    setEdits(nextEdits); setFresh(nextFresh.filter(Boolean));
  }
  const save = () => run({
    action: "import_boq", contractId: contract.id, fileName: "Tablo düzenlemesi",
    rows: changed.map((row) => ({ id: row.id, pozNo: row.pozNo, description: row.description, section: row.section, lineKind: row.lineKind, unit: row.unit, contractQtyMilli: parseNumber(row.qty, "qty") ?? 0, unitPriceCents: parseNumber(row.price, "money") ?? 0 })),
  }, `${changed.length} poz kaydedildi.`);
  const bulk = (op: string, value: unknown, done: string) => run({ action: "bulk_boq", contractId: contract.id, ids: picked, op, value }, done);
  async function searchLibrary(text: string) { const response = await fetcher(`/api/hakedis?library=${encodeURIComponent(text)}`); if (response.ok) setLibrary(((await response.json()) as { library: LibraryRow[] }).library); }
  function move(direction: -1 | 1) {
    const ids = items.map((item) => item.id), at = ids.indexOf(picked[0]), to = at + direction;
    if (to < 0 || to >= ids.length) return;
    [ids[at], ids[to]] = [ids[to], ids[at]]; void run({ action: "bulk_boq", contractId: contract.id, ids, op: "order" }, "Sıra değişti.");
  }

  return <section className="hk-card hk-no-print">
    <div className="hk-card-head"><h2>{info.line === "goturu" ? "İş grupları ve pursantaj" : "Pozlar ve birim fiyatlar"}</h2>{isEditable && <div className="hk-toolbar">
      <button type="button" className="hk-btn" onClick={() => setFresh((old) => [...old, blank()])}><Plus size={16} aria-hidden="true" /> Satır ekle</button>
      <button type="button" className="hk-btn" aria-expanded={library !== null} onClick={() => (library ? setLibrary(null) : void searchLibrary(""))}><BookOpen size={16} aria-hidden="true" /> Kütüphaneden ekle</button>
      <button type="button" className="hk-btn hk-btn-primary" onClick={onImport}><Upload size={16} aria-hidden="true" /> Excel / CSV yükle</button></div>}</div>

    {library && <div className="hk-library"><label className="hk-search"><Search size={16} aria-hidden="true" /><input type="search" aria-label="Poz kütüphanesinde ara" placeholder="Kayıtlı pozlarda ara" value={term} onChange={(event) => { setTerm(event.target.value); void searchLibrary(event.target.value); }} /></label>
      {library.length ? <ul>{library.slice(0, 60).map((row) => { const used = items.some((item) => item.poz_no === row.poz_no) || fresh.some((item) => item.pozNo === row.poz_no); return <li key={row.id}><span><b>{row.poz_no}</b> {row.description}<small>{row.section ? `${row.section} · ` : ""}{row.unit} · {formatCents(row.unit_price_cents, currency)}</small></span><button type="button" className="hk-btn" disabled={used} onClick={() => setFresh((old) => [...old, blank({ pozNo: row.poz_no, description: row.description, unit: row.unit, section: row.section, lineKind: "birim", price: centsToInput(row.unit_price_cents) })])}>{used ? "Eklendi" : "Ekle"}</button></li>; })}</ul>
        : <Empty>Kütüphanede eşleşen poz yok. Tablodan poz seçip “Kütüphaneye kaydet” ile ekleyebilir veya dosyadan “Firma poz kütüphanesi” olarak yükleyebilirsiniz.</Empty>}</div>}

    {(items.length > 0 || fresh.length > 0) && <div className="hk-filterbar">
      <label className="hk-search"><Search size={16} aria-hidden="true" /><input type="search" aria-label="Pozlarda ara" placeholder="Poz no veya açıklama" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
      {sections.length > 0 && <select aria-label="Bölüm" value={section} onChange={(event) => setSection(event.target.value)}><option value="">Bütün bölümler</option>{sections.map((name) => <option key={name}>{name}</option>)}</select>}
      <span className="hk-muted">{shown.length} / {items.length} poz · toplam {formatCents(total, currency)}</span></div>}
    {picked.length > 0 && <div className="hk-bulk"><b>{picked.length} poz seçili</b>
      {isEditable && <><input aria-label="Bölüm adı" list="hk-sections" placeholder="Bölüm adı" value={bulkSection} onChange={(event) => setBulkSection(event.target.value)} /><button type="button" className="hk-btn" disabled={busy} onClick={() => void bulk("section", bulkSection, "Bölüm yazıldı.")}>Bölümü yaz</button>
      <input aria-label="Fiyat değişimi yüzde" inputMode="decimal" placeholder="Fiyat % (ör. 10, -5)" value={bulkPct} onChange={(event) => setBulkPct(event.target.value)} /><button type="button" className="hk-btn" disabled={busy || !parseNumber(bulkPct, "rate")} onClick={() => void bulk("price", parseNumber(bulkPct, "rate"), "Fiyatlar güncellendi.")}>Fiyatı değiştir</button>
      {picked.length === 1 && <><button type="button" className="hk-btn" aria-label="Yukarı taşı" disabled={busy} onClick={() => move(-1)}><ArrowUp size={16} /></button><button type="button" className="hk-btn" aria-label="Aşağı taşı" disabled={busy} onClick={() => move(1)}><ArrowDown size={16} /></button></>}
      <button type="button" className="hk-btn" disabled={busy} onClick={() => void run({ action: "save_library", rows: items.filter((item) => picked.includes(item.id) && item.line_kind !== "goturu").map((item) => ({ pozNo: item.poz_no, description: item.description, unit: item.unit, section: item.section, unitPriceCents: item.unit_price_cents })) }, "Pozlar firma kütüphanesine kaydedildi.")}>Kütüphaneye kaydet</button>
      <button type="button" className="hk-btn hk-btn-danger" disabled={busy} onClick={() => { if (window.confirm(`${picked.length} poz silinsin mi? Taslak dönemlerdeki metrajları da silinir.`)) void bulk("delete", null, "Pozlar silindi."); }}>Sil</button></>}</div>}
    <datalist id="hk-sections">{sections.map((name) => <option key={name} value={name} />)}</datalist>

    {page.length === 0 ? <Empty>{items.length ? "Bu süzgece uyan poz yok." : "Henüz poz yok. Excel dosyanızı yükleyin, satır ekleyin veya Excel'den kopyalayıp ilk satıra yapıştırın."}</Empty>
      : <div className="hk-sheet hk-table-wrap" role="region" aria-label="Poz tablosu" tabIndex={0}><table className="hk-table hk-grid"><thead><tr><th><input type="checkbox" aria-label="Görünen bütün pozları seç" checked={shown.length > 0 && picked.length === shown.length} onChange={(event) => setPicked(event.target.checked ? shown.map((item) => item.id) : [])} /></th><th>Poz no</th><th>Açıklama</th><th>Bölüm</th><th>Ödeme biçimi</th><th>Birim</th><th className="num">Miktar</th><th className="num">Birim fiyat / bedel</th><th className="num">Tutar</th><th className="num">Yapılan</th></tr></thead>
        <tbody>{page.map((row, index) => {
          const off = !isEditable || row.locked, cell = (column: number) => ({ grid: "poz", row: index, column, onPaste: isEditable ? paste : undefined }), item = row.id ? items.find((entry) => entry.id === row.id) : undefined, sum = amount(row), done = item && item.contract_qty_milli > 0 ? ((item.approved_qty_milli ?? 0) / item.contract_qty_milli) * 100 : 0;
          return <tr key={row.key} className={edits[row.key] || !row.id ? "edited" : ""}>
            <td>{row.id ? <input type="checkbox" aria-label={`${row.pozNo} pozunu seç`} checked={picked.includes(row.id)} onChange={(event) => setPicked((old) => (event.target.checked ? [...old, row.id!] : old.filter((id) => id !== row.id)))} /> : <button type="button" className="hk-x" aria-label="Yeni satırı kaldır" onClick={() => setFresh((old) => old.filter((entry) => entry.key !== row.key))}>×</button>}</td>
            <td><input aria-label="Poz no" className="w-poz" disabled={off} value={row.pozNo} onChange={(event) => update(row, { pozNo: event.target.value })} {...gridProps(cell(0))} /></td>
            <td><input aria-label={`${row.pozNo} açıklaması`} className="w-text" title={row.description} disabled={off} value={row.description} onChange={(event) => update(row, { description: event.target.value })} {...gridProps(cell(1))} /></td>
            <td><input aria-label={`${row.pozNo} bölümü`} className="w-sec" list="hk-sections" title={row.section} disabled={!isEditable} value={row.section} onChange={(event) => update(row, { section: event.target.value })} {...gridProps(cell(2))} /></td>
            <td><select aria-label={`${row.pozNo} ödeme biçimi`} disabled={off} value={row.lineKind} onChange={(event) => { const lineKind = event.target.value as LineKind; update(row, { lineKind, unit: lineKind === "goturu" ? "%" : row.unit === "%" ? info.units[0] : row.unit }); }}>{LINE_KINDS.map((kind) => <option key={kind} value={kind}>{LINE_KIND_LABELS[kind]}</option>)}</select></td>
            <td><select aria-label={`${row.pozNo} birimi`} disabled={off || row.lineKind === "goturu"} value={row.lineKind === "goturu" ? "%" : row.unit} onChange={(event) => update(row, { unit: event.target.value })}>{ALLOWED_UNITS.map((unit) => <option key={unit}>{unit}</option>)}</select></td>
            <td className="num"><NumberField cell kind="qty" label={`${row.pozNo} miktarı`} disabled={off || row.lineKind === "goturu"} value={row.lineKind === "goturu" ? "100" : row.qty} onChange={(qty) => update(row, { qty })} grid={cell(5)} /></td>
            <td className="num"><NumberField cell kind="money" label={`${row.pozNo} fiyatı`} disabled={off} value={row.price} onChange={(price) => update(row, { price })} grid={cell(6)} /></td>
            <td className="num"><b>{sum === null ? "—" : formatCents(sum, currency)}</b></td>
            <td className={`num ${done > 100 ? "hk-over" : ""}`} title={item ? `Onaylı dönemlerde ${formatMilli(item.approved_qty_milli ?? 0)} ${item.unit}` : ""}>{item ? `%${done.toLocaleString("tr-TR", { maximumFractionDigits: 1 })}` : "—"}{row.locked && <small>Kilitli</small>}</td>
          </tr>; })}</tbody>
        <tfoot><tr className="total-row"><td colSpan={8}>Pozların sözleşme toplamı</td><td className="num">{formatCents(total, currency)}</td><td /></tr></tfoot></table></div>}
    {shown.length > limit && <button type="button" className="hk-btn" onClick={() => setLimit((value) => value + 300)}>{shown.length - limit} poz daha göster</button>}
    {total !== contract.contract_amount_cents && items.length > 0 && <p className="hk-hint">Poz toplamı ile geçerli sözleşme bedeli ({formatCents(contract.contract_amount_cents, currency)}) arasında {formatCents(total - contract.contract_amount_cents, currency)} fark var.</p>}
    {changed.length > 0 && <div className="hk-savebar"><span><b>{changed.length} satır kaydedilmedi</b>{invalid.length > 0 && ` · ${invalid.length} satırda eksik veya anlaşılmayan değer var`}</span><button type="button" className="hk-btn" onClick={() => { setEdits({}); setFresh([]); }}>Vazgeç</button><button type="button" className="hk-btn hk-btn-primary" disabled={busy || invalid.length > 0} onClick={() => void save()}>Pozları kaydet</button></div>}
  </section>;
}
