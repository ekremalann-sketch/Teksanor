"use client";
import { useState } from "react";
import { AlertTriangle, Plus, Upload } from "lucide-react";
import {
  ALLOWED_TEVKIFAT_NUMS, ALLOWED_VAT_RATES, DEDUCTION_CATEGORIES, formatCents, formatMilli, formatPercentTr, overrunLabel, REPORT_KIND_LABELS, REPORT_KINDS, tevkifatLabel,
  type DeductionCategory, type HakedisDetailBundle, type ReportKind, type TevkifatNum, type VatRate,
} from "@/lib/hakedis-calc";
import type { TypeInfo } from "@/lib/hakedis-types";
import { milliToInput } from "@/lib/money-input";
import { Empty, gridProps, NumberField, parseNumber, type DeductionType, type RunAction } from "./shared";
import type { DraftApi, TakeoffDraft } from "./usePeriodDraft";

type Base = { bundle: HakedisDetailBundle; api: DraftApi; info: TypeInfo };
export type OverrunState = { approved: boolean; reason: string; setApproved: (value: boolean) => void; setReason: (value: string) => void };

/** Dönem miktarları: önceki, bu dönem, toplam. Miktarı metraj cetvelinden gelen satır burada kilitlidir. */
export function QuantityTab({ bundle, api, info, overrun, onImport }: Base & { overrun: OverrunState; onImport: () => void }) {
  const { draft, parsed, locked, change } = api, [filter, setFilter] = useState("");
  const [limit, setLimit] = useState(200);
  if (!draft || !parsed) return null;
  const currency = bundle.contract.currency, { totals, overruns, measured } = parsed;
  const wanted = filter.toLocaleLowerCase("tr-TR"), rows = bundle.measurements.map((row, index) => ({ row, line: totals.lines[index] })).filter(({ row }) => !wanted || `${row.poz_no} ${row.description} ${row.section ?? ""}`.toLocaleLowerCase("tr-TR").includes(wanted));
  const setLine = (id: string, patch: Partial<{ qty: string; note: string }>) => change((old) => ({ lines: { ...old.lines, [id]: { qty: old.lines[id]?.qty ?? "", note: old.lines[id]?.note ?? "", ...patch } } }));
  const paste = (start: number, column: number, cells: string[][]) => change((old) => {
    const lines = { ...old.lines };
    cells.forEach((cell, offset) => { const id = rows[start + offset]?.row.boq_item_id; if (!id) return; const current = lines[id] ?? { qty: "", note: "" }; lines[id] = column === 0 ? { qty: measured.has(id) ? current.qty : cell[0], note: cell[1] ?? current.note } : { ...current, note: cell[0] }; });
    return { lines };
  });
  return <section className="hk-card hk-no-print">
    <div className="hk-card-head"><h2>Bu dönem yapılan işler</h2>{!locked && <button type="button" className="hk-btn" onClick={onImport}><Upload size={16} aria-hidden="true" /> Excel / CSV'den miktar yükle</button>}</div>
    <div className="hk-form-grid four">
      <label className="hk-field"><span>Dönem başlangıcı</span><input type="date" disabled={locked} value={draft.periodStart} onChange={(event) => change({ periodStart: event.target.value })} /></label>
      <label className="hk-field"><span>Dönem bitişi</span><input type="date" disabled={locked} value={draft.periodEnd} onChange={(event) => change({ periodEnd: event.target.value })} /></label>
      <label className="hk-field"><span>Hak ediş türü</span><select disabled={locked} value={draft.reportKind} onChange={(event) => change({ reportKind: event.target.value as ReportKind })}>{REPORT_KINDS.map((kind) => <option key={kind} value={kind}>{REPORT_KIND_LABELS[kind]}</option>)}</select></label>
      <label className="hk-field"><span>Dönem notu</span><input disabled={locked} value={draft.notes} onChange={(event) => change({ notes: event.target.value })} /></label>
    </div>
    {overruns.length > 0 && !locked && <div className="hk-overrun-box" role="alert"><strong><AlertTriangle size={16} aria-hidden="true" /> Sözleşme aşımı var ({overruns.slice(0, 6).map(overrunLabel).join(", ")}{overruns.length > 6 ? ` ve ${overruns.length - 6} poz` : ""})</strong>
      <p className="hk-muted">Kaydetmek ve onaya göndermek için gerekçe yazın. Aşımı, hak edişi onaylayan kişi onaylar.</p>
      <label className="hk-overrun-check"><input type="checkbox" checked={overrun.approved} onChange={(event) => overrun.setApproved(event.target.checked)} /><span>Aşımı gördüm, miktarları kontrol ettim</span></label>
      <input className="hk-overrun-reason" value={overrun.reason} onChange={(event) => overrun.setReason(event.target.value)} placeholder="Gerekçe (en az 10 karakter, ör. revize proje onayı)" aria-label="Sözleşme aşım gerekçesi" /></div>}
    {bundle.measurements.length > 8 && <div className="hk-filterbar"><input type="search" aria-label="Pozlarda ara" placeholder="Poz, açıklama veya bölüm ara" value={filter} onChange={(event) => setFilter(event.target.value)} /></div>}
    {!bundle.measurements.length ? <Empty>Bu sözleşmede poz yok. Önce “Pozlar” bölümünden ekleyin veya dosyadan yükleyin.</Empty>
      : <div className="hk-table-wrap hk-sheet" role="region" aria-label="Dönem miktarları" tabIndex={0}><table className="hk-table hk-grid"><thead><tr><th>Poz no</th><th>İş kalemi</th><th>Birim</th><th className="num">Sözleşme</th><th className="num">Önceki</th><th className="num">Bu dönem</th><th className="num">Toplam</th><th className="num">%</th><th className="num">Bu dönem tutarı</th><th>Not</th></tr></thead>
        <tbody>{rows.slice(0, limit).map(({ row, line }, index) => { const fromSheet = measured.has(row.boq_item_id), pct = row.contract_qty_milli > 0 ? (line.cumulativeQtyMilli / row.contract_qty_milli) * 100 : 0, over = line.cumulativeQtyMilli > row.contract_qty_milli;
          return <tr key={row.boq_item_id} className={over ? "over" : ""}><td><b>{row.poz_no}</b></td><td>{row.description}{row.section && <small className="hk-why">{row.section}</small>}</td><td>{row.unit}</td><td className="num">{formatMilli(row.contract_qty_milli)}</td><td className="num">{formatMilli(line.prevQtyMilli)}</td>
            <td className="num"><NumberField cell kind="qty" label={`${row.poz_no} ${row.description} bu dönem miktarı (${row.unit})`} disabled={locked || fromSheet} value={fromSheet ? milliToInput(measured.get(row.boq_item_id)) : draft.lines[row.boq_item_id]?.qty ?? ""} onChange={(qty) => setLine(row.boq_item_id, { qty })} grid={{ grid: "donem", row: index, column: 0, onPaste: locked ? undefined : paste }} />{fromSheet && <small className="hk-why">{info.takeoff.title}nden</small>}</td>
            <td className="num">{formatMilli(line.cumulativeQtyMilli)}</td><td className={`num ${over ? "hk-over" : ""}`}>{pct.toLocaleString("tr-TR", { maximumFractionDigits: 1 })}</td><td className="num"><b>{formatCents(line.currentAmountCents, currency)}</b></td>
            <td><input className="cell-note" disabled={locked} aria-label={`${row.poz_no} notu`} value={draft.lines[row.boq_item_id]?.note ?? ""} onChange={(event) => setLine(row.boq_item_id, { note: event.target.value })} {...gridProps({ grid: "donem", row: index, column: 1, onPaste: locked ? undefined : paste })} /></td></tr>; })}</tbody>
        <tfoot><tr className="total-row"><td colSpan={7}>Bu dönem yapılan iş toplamı</td><td className="num">{formatPercentTr(totals.contractCompletionPct)}</td><td className="num">{formatCents(totals.currentGrossCents, currency)}</td><td /></tr></tfoot></table></div>}
    {rows.length > limit && <button type="button" className="hk-btn" onClick={() => setLimit((value) => value + 300)}>{rows.length - limit} poz daha göster</button>}
  </section>;
}

export function TakeoffTab({ bundle, api, info }: Base) {
  const { draft, parsed, locked, change } = api, [poz, setPoz] = useState("");
  if (!draft || !parsed) return null;
  const items = bundle.measurements.filter((row) => row.line_kind !== "goturu"), labels = info.takeoff, rows = draft.takeoffs.map((row, index) => ({ row, index })).filter(({ row }) => !poz || row.boq_item_id === poz);
  const update = (index: number, patch: Partial<TakeoffDraft>) => change((old) => ({ takeoffs: old.takeoffs.map((row, at) => (at === index ? { ...row, ...patch } : row)) }));
  const blank = (): TakeoffDraft => ({ boq_item_id: poz || draft.takeoffs.at(-1)?.boq_item_id || items[0]?.boq_item_id || "", place: "", doc_no: draft.takeoffs.at(-1)?.doc_no ?? "", measured_on: draft.takeoffs.at(-1)?.measured_on || draft.periodEnd, dims: ["", "", "", ""], is_minus: false });
  function paste(start: number, column: number, cells: string[][]) {
    change((old) => { const takeoffs = [...old.takeoffs]; cells.forEach((line, offset) => {
      const index = rows[start + offset]?.index ?? takeoffs.length, row = { ...(takeoffs[index] ?? blank()) }, dims = [...row.dims] as TakeoffDraft["dims"];
      line.forEach((text, at) => { const target = column + at; if (target === 0) row.doc_no = text; else if (target === 1) row.place = text; else if (target < 6) dims[target - 2] = text; });
      if (takeoffs.length < 2000) takeoffs[index] = { ...row, dims };
    }); return { takeoffs }; });
  }
  const unit = (id: string) => items.find((item) => item.boq_item_id === id)?.unit ?? "";
  return <section className="hk-card hk-no-print">
    <div className="hk-card-head"><h2>{labels.title}</h2>{!locked && items.length > 0 && <button type="button" className="hk-btn hk-btn-primary" onClick={() => change((old) => ({ takeoffs: [...old.takeoffs, blank()] }))}><Plus size={16} aria-hidden="true" /> Satır ekle</button>}</div>
    <p className="hk-muted">Miktar = girilen ölçülerin çarpımı. Boş ölçü hesaba katılmaz; minha satırı düşülür. Bu cetvelde satırı olan pozun dönem miktarı buradan alınır.</p>
    {!items.length ? <Empty>Ölçülecek birim fiyatlı poz yok. Götürü iş gruplarının ilerleme yüzdesi “Dönemler” bölümünde girilir.</Empty> : <>
      <div className="hk-filterbar"><select aria-label="Poz süzgeci" value={poz} onChange={(event) => setPoz(event.target.value)}><option value="">Bütün pozlar</option>{items.map((item) => <option key={item.boq_item_id} value={item.boq_item_id}>{item.poz_no} · {item.description}</option>)}</select></div>
      {!rows.length ? <Empty>{locked ? "Bu dönemde cetvel satırı yok." : "Satır ekleyin veya Excel'den kopyaladığınız ölçüleri ilk satıra yapıştırın."}</Empty>
        : <div className="hk-sheet hk-table-wrap" role="region" aria-label={labels.title} tabIndex={0}><table className="hk-table hk-grid"><thead><tr><th>Poz</th><th>{labels.doc}</th><th>{labels.place}</th><th>Tarih</th>{labels.dims.map((name) => <th className="num" key={name}>{name}</th>)}<th>Minha</th><th className="num">Miktar</th>{!locked && <th><span className="sr-only">Sil</span></th>}</tr></thead>
          <tbody>{rows.map(({ row, index }, at) => <tr key={index} className={row.is_minus ? "minus" : ""}>
            <td><select aria-label={`${index + 1}. satır pozu`} disabled={locked} value={row.boq_item_id} onChange={(event) => update(index, { boq_item_id: event.target.value })}>{items.map((item) => <option key={item.boq_item_id} value={item.boq_item_id}>{item.poz_no} · {item.description.slice(0, 40)}</option>)}</select></td>
            <td><input className="w-poz" aria-label={labels.doc} disabled={locked} value={row.doc_no} onChange={(event) => update(index, { doc_no: event.target.value })} {...gridProps({ grid: "metraj", row: at, column: 0, onPaste: paste })} /></td>
            <td><input className="w-text" aria-label={labels.place} disabled={locked} value={row.place} onChange={(event) => update(index, { place: event.target.value })} {...gridProps({ grid: "metraj", row: at, column: 1, onPaste: paste })} /></td>
            <td><input type="date" aria-label="Tarih" disabled={locked} value={row.measured_on} onChange={(event) => update(index, { measured_on: event.target.value })} /></td>
            {row.dims.map((value, dim) => <td className="num" key={dim}><NumberField cell kind="qty" label={labels.dims[dim]} disabled={locked} value={value} onChange={(text) => update(index, { dims: row.dims.map((old, i) => (i === dim ? text : old)) as TakeoffDraft["dims"] })} grid={{ grid: "metraj", row: at, column: dim + 2, onPaste: paste }} /></td>)}
            <td className="mid"><input type="checkbox" aria-label="Minha (düşülecek)" disabled={locked} checked={row.is_minus} onChange={(event) => update(index, { is_minus: event.target.checked })} /></td>
            <td className="num"><b>{formatMilli(parsed.takeoffs[index]?.qty_milli ?? 0)}</b> {unit(row.boq_item_id)}</td>
            {!locked && <td><button type="button" className="hk-x" aria-label={`${index + 1}. satırı sil`} onClick={() => change((old) => ({ takeoffs: old.takeoffs.filter((_, i) => i !== index) }))}>×</button></td>}</tr>)}</tbody>
          <tfoot>{[...parsed.measured].filter(([id]) => !poz || id === poz).map(([id, qty]) => <tr className="total-row" key={id}><td colSpan={9}>{items.find((item) => item.boq_item_id === id)?.poz_no} toplamı</td><td className="num">{formatMilli(qty)} {unit(id)}</td>{!locked && <td />}</tr>)}</tfoot></table></div>}</>}
  </section>;
}

export function DeductionTab({ bundle, api, types, canEdit, busy, run }: Base & { types: DeductionType[]; canEdit: boolean; busy: boolean; run: RunAction }) {
  const { draft, parsed, locked, change } = api;
  const [newType, setNewType] = useState({ name: "", category: "diger" as DeductionCategory, rate: "" });
  if (!draft || !parsed) return null;
  const { contract } = bundle, currency = contract.currency, { totals } = parsed, limit = bundle.tevkifatLimit;
  const update = (index: number, patch: Partial<(typeof draft.deductions)[number]>) => change((old) => ({ deductions: old.deductions.map((row, at) => (at === index ? { ...row, ...patch } : row)) }));
  const add = (type?: DeductionType) => change((old) => ({ deductions: [...old.deductions, { name: type?.name ?? "", category: type?.category ?? "diger", mode: type?.rate_mpct ? "oran" : "tutar", value: type?.rate_mpct ? milliToInput(type.rate_mpct) : "", note: "" }] }));
  const standard: Array<[string, string, number]> = [["Teminat kesintisi", `%${draft.retention || 0}`, totals.retentionCents], ["Avans mahsubu", "Tutar", totals.advanceDeductionCents], ["Damga vergisi", `%${draft.stamp || 0}`, totals.stampTaxCents], ["Stopaj", `%${draft.withholding || 0}`, totals.withholdingCents], ["Ceza / SGK", "Tutar", totals.penaltyDeductionCents]];
  const typeRate = newType.rate.trim() ? parseNumber(newType.rate, "rate") : null;
  return <div className="hk-stack hk-no-print">
    <section className="hk-card"><div className="hk-card-head"><h2>Vergi ve sözleşme kesintileri</h2><span className="hk-muted">{bundle.report.tax_source ? `Oran dayanağı: ${bundle.report.tax_source}` : "Oranlar firma ayarından veya elle girilir"}</span></div>
      <div className="hk-form-grid four">
        <label className="hk-field"><span>KDV oranı</span><select value={draft.vat} disabled={locked} onChange={(event) => change({ vat: Number(event.target.value) as VatRate })}>{ALLOWED_VAT_RATES.map((rate) => <option key={rate} value={rate}>%{rate}</option>)}</select></label>
        <label className="hk-field"><span>KDV tevkifatı</span><select value={draft.tevkifat} disabled={locked} onChange={(event) => change({ tevkifat: Number(event.target.value) as TevkifatNum })}>{ALLOWED_TEVKIFAT_NUMS.map((num) => <option key={num} value={num}>{tevkifatLabel(num)}</option>)}</select></label>
        <NumberField kind="rate" label="Teminat kesintisi (%)" disabled={locked} value={draft.retention} onChange={(retention) => change({ retention })} />
        <NumberField kind="money" label={`Avans mahsubu (${currency})`} disabled={locked} value={draft.advance} onChange={(advance) => change({ advance })} />
        <NumberField kind="rate" label="Damga vergisi (%)" disabled={locked} value={draft.stamp} onChange={(stamp) => change({ stamp })} />
        <NumberField kind="rate" label="Stopaj (%)" disabled={locked} value={draft.withholding} onChange={(withholding) => change({ withholding })} />
        <NumberField kind="money" label={`Ceza / SGK (${currency})`} disabled={locked} value={draft.penalty} onChange={(penalty) => change({ penalty })} />
      </div>
      {bundle.balances.advanceTotalCents !== null && <p className="hk-hint">Avans: verilen {formatCents(bundle.balances.advanceTotalCents, currency)}, onaylı dönemlerde düşülen {formatCents(bundle.balances.advanceUsedCents, currency)}, düşülebilecek en çok {formatCents(Math.max(0, bundle.balances.advanceTotalCents - bundle.balances.advanceUsedCents), currency)}.</p>}
      {totals.tevkifatNum > 0 && currency === "TRY" && (limit ? totals.subtotalWithPriceDiffCents + totals.vatCents < limit.value && <p className="hk-hint uyari">KDV dahil dönem tutarı, tevkifat alt sınırının ({formatCents(limit.value)}; {limit.source}) altında. Tevkifat uygulanıp uygulanmayacağını mali müşavirinize sorun.</p> : <p className="hk-hint">Bu dönemin yılı için tevkifat alt sınırı tanımlı değil. Aşağıdaki vergi ayarlarından girebilirsiniz.</p>)}
    </section>
    <section className="hk-card"><div className="hk-card-head"><h2>Diğer kesintiler</h2>{!locked && <div className="hk-toolbar">{types.length > 0 && <select aria-label="Kayıtlı kesinti türü ekle" value="" onChange={(event) => { const found = types.find((type) => type.id === event.target.value); if (found) add(found); }}><option value="">Kayıtlı türden ekle</option>{types.map((type) => <option key={type.id} value={type.id}>{type.name}</option>)}</select>}<button type="button" className="hk-btn" onClick={() => add()}><Plus size={16} aria-hidden="true" /> Kesinti ekle</button></div>}</div>
      {draft.deductions.length > 0 && <div className="hk-table-wrap" role="region" aria-label="Diğer kesintiler" tabIndex={0}><table className="hk-table hk-grid"><thead><tr><th>Kesinti</th><th>Tür</th><th>Hesap</th><th className="num">Oran / tutar</th><th className="num">Kesinti tutarı</th><th>Açıklama</th>{!locked && <th><span className="sr-only">Sil</span></th>}</tr></thead><tbody>
        {draft.deductions.map((row, index) => <tr key={index}><td><input className="w-text" aria-label="Kesinti adı" disabled={locked} value={row.name} onChange={(event) => update(index, { name: event.target.value })} /></td>
          <td><select aria-label="Kesinti türü" disabled={locked} value={row.category} onChange={(event) => update(index, { category: event.target.value as DeductionCategory })}>{Object.entries(DEDUCTION_CATEGORIES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></td>
          <td><select aria-label="Hesap biçimi" disabled={locked} value={row.mode} onChange={(event) => update(index, { mode: event.target.value as "tutar" | "oran", value: "" })}><option value="tutar">Tutar</option><option value="oran">Dönem tutarının %’si</option></select></td>
          <td className="num"><NumberField cell kind={row.mode === "oran" ? "rate" : "money"} label="Oran veya tutar" disabled={locked} value={row.value} onChange={(value) => update(index, { value })} /></td><td className="num"><b>{formatCents(parsed.deductions[index]?.amount_cents ?? 0, currency)}</b></td>
          <td><input className="w-text" aria-label="Kesinti açıklaması" disabled={locked} value={row.note} onChange={(event) => update(index, { note: event.target.value })} /></td>{!locked && <td><button type="button" className="hk-x" aria-label={`${row.name} kesintisini sil`} onClick={() => change((old) => ({ deductions: old.deductions.filter((_, at) => at !== index) }))}>×</button></td>}</tr>)}</tbody></table></div>}
      {canEdit && <details className="hk-details"><summary>Firma kesinti türlerini düzenle ({types.length})</summary>
        {types.map((type) => <p className="hk-line" key={type.id}><span><b>{type.name}</b> · {DEDUCTION_CATEGORIES[type.category] ?? "Diğer"}{type.rate_mpct ? ` · %${milliToInput(type.rate_mpct)}` : ""}</span><button type="button" className="hk-btn" disabled={busy} onClick={() => void run({ action: "delete_deduction_type", id: type.id }, "Kesinti türü silindi. Kayıtlı hak edişler değişmez.")}>Sil</button></p>)}
        <div className="hk-form-grid four"><label className="hk-field"><span>Kesinti adı</span><input value={newType.name} placeholder="Ör. Yemek bedeli" onChange={(event) => setNewType({ ...newType, name: event.target.value })} /></label><label className="hk-field"><span>Tür</span><select value={newType.category} onChange={(event) => setNewType({ ...newType, category: event.target.value as DeductionCategory })}>{Object.entries(DEDUCTION_CATEGORIES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label><NumberField kind="rate" label="Sabit oran (%) – isteğe bağlı" value={newType.rate} onChange={(rate) => setNewType({ ...newType, rate })} />
          <div className="hk-field hk-row-actions"><button type="button" className="hk-btn" disabled={busy || newType.name.trim().length < 2 || (newType.rate.trim() !== "" && typeRate === null)} onClick={async () => { if (await run({ action: "save_deduction_type", name: newType.name, category: newType.category, rateMpct: typeRate }, "Kesinti türü kaydedildi.")) setNewType({ name: "", category: "diger", rate: "" }); }}>Türü kaydet</button></div></div></details>}
    </section>
    <section className="hk-card"><div className="hk-card-head"><h2>Kesinti özeti</h2></div><div className="hk-table-wrap"><table className="hk-table"><tbody>
      {[...standard, ...parsed.deductions.map((row): [string, string, number] => [row.name || "Kesinti", row.rate_mpct === null ? "Tutar" : `%${milliToInput(row.rate_mpct)}`, row.amount_cents])].filter((row) => row[2] !== 0).map(([name, how, cents], index) => <tr key={index}><td>{name}</td><td>{how}</td><td className="num">{formatCents(cents, currency)}</td></tr>)}
      <tr className="total-row"><td colSpan={2}>Toplam kesinti</td><td className="num">{formatCents(totals.totalDeductionsCents, currency)}</td></tr></tbody></table></div></section>
  </div>;
}

export function PriceDiffTab({ bundle, api }: Base) {
  const { draft, parsed, locked, change } = api;
  if (!draft || !parsed) return null;
  const currency = bundle.contract.currency, update = (index: number, patch: Partial<(typeof draft.priceRows)[number]>) => change((old) => ({ priceRows: old.priceRows.map((row, at) => (at === index ? { ...row, ...patch } : row)) }));
  return <section className="hk-card hk-no-print"><div className="hk-card-head"><h2>Fiyat farkı</h2><div className="hk-chips" role="group" aria-label="Fiyat farkı yöntemi"><button type="button" disabled={locked} aria-pressed={draft.priceMode === "elle"} onClick={() => change({ priceMode: "elle" })}>Tutarı ben gireceğim</button><button type="button" disabled={locked} aria-pressed={draft.priceMode === "endeks"} onClick={() => change((old) => ({ priceMode: "endeks", priceRows: old.priceRows.length ? old.priceRows : [{ name: "Sabit kısım", weight: "", base: "1", current: "1" }, { name: "", weight: "", base: "", current: "" }] }))}>Endeksle hesapla</button></div></div>
    {draft.priceMode === "elle" ? <div className="hk-form-grid"><NumberField kind="money" label={`Fiyat farkı (${currency}); eksi olabilir`} disabled={locked} value={draft.priceDiff} onChange={(priceDiff) => change({ priceDiff })} /></div> : <>
      <p className="hk-muted">Ağırlıkları, endeksleri ve çarpanı sözleşmenizden ve yayımlanan endekslerden siz girersiniz. Fiyat farkı = esas tutar × çarpan × (Σ ağırlık × güncel ÷ temel − 1)</p>
      <div className="hk-form-grid"><NumberField kind="money" label={`Esas tutar (${currency}); boşsa bu dönem işi`} disabled={locked} value={draft.priceBasis} placeholder={formatCents(parsed.totals.currentGrossCents, currency)} onChange={(priceBasis) => change({ priceBasis })} /><NumberField kind="qty" label="Çarpan" disabled={locked} value={draft.priceFactor} onChange={(priceFactor) => change({ priceFactor })} /><label className="hk-field"><span>Yöntem / dayanak</span><input disabled={locked} value={draft.priceMethod} placeholder="Ör. sözleşme madde 14, endeks ayı" onChange={(event) => change({ priceMethod: event.target.value })} /></label></div>
      <div className="hk-table-wrap" role="region" aria-label="Endeksler" tabIndex={0}><table className="hk-table hk-grid"><thead><tr><th>Girdi</th><th className="num">Ağırlık (%)</th><th className="num">Temel endeks</th><th className="num">Güncel endeks</th><th className="num">Ağırlıklı oran</th>{!locked && <th><span className="sr-only">Sil</span></th>}</tr></thead>
        <tbody>{draft.priceRows.map((row, index) => { const read = parsed.priceDiff?.rows[index], ratio = read?.baseMilli ? (read.weightMilli / 100_000) * (read.currentMilli / read.baseMilli) : 0; return <tr key={index}><td><input className="w-text" aria-label="Girdi adı" disabled={locked} value={row.name} placeholder="Ör. İşçilik" onChange={(event) => update(index, { name: event.target.value })} /></td>
          <td className="num"><NumberField cell kind="rate" label="Ağırlık yüzde" disabled={locked} value={row.weight} onChange={(weight) => update(index, { weight })} grid={{ grid: "endeks", row: index, column: 0 }} /></td><td className="num"><NumberField cell kind="qty" label="Temel endeks" disabled={locked} value={row.base} onChange={(base) => update(index, { base })} grid={{ grid: "endeks", row: index, column: 1 }} /></td><td className="num"><NumberField cell kind="qty" label="Güncel endeks" disabled={locked} value={row.current} onChange={(current) => update(index, { current })} grid={{ grid: "endeks", row: index, column: 2 }} /></td>
          <td className="num">{ratio.toLocaleString("tr-TR", { minimumFractionDigits: 6, maximumFractionDigits: 6 })}</td>{!locked && <td><button type="button" className="hk-x" aria-label="Endeks satırını sil" onClick={() => change((old) => ({ priceRows: old.priceRows.filter((_, at) => at !== index) }))}>×</button></td>}</tr>; })}</tbody>
        <tfoot><tr className="total-row"><td>Toplam</td><td className="num">%{milliToInput(parsed.priceDiff?.rows.reduce((sum, row) => sum + row.weightMilli, 0) ?? 0)}</td><td colSpan={2} /><td className="num">{parsed.priceFactor.toLocaleString("tr-TR", { minimumFractionDigits: 6, maximumFractionDigits: 6 })}</td>{!locked && <td />}</tr></tfoot></table></div>
      {!locked && <button type="button" className="hk-btn" onClick={() => change((old) => ({ priceRows: [...old.priceRows, { name: "", weight: "", base: "", current: "" }] }))}><Plus size={16} aria-hidden="true" /> Endeks satırı ekle</button>}</>}
    <p className="hk-result"><span>Bu dönem fiyat farkı</span><strong>{formatCents(parsed.totals.priceDiffCents, currency)}</strong></p>
    <p className="hk-muted">Hesap girdiğiniz değerlere dayanır; hukuki veya mali görüş değildir.</p>
  </section>;
}
