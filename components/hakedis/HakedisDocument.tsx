"use client";
import type { ReactNode } from "react";
import {
  documentSigners, formatCents, formatDeductionCents, formatIbanDisplay, formatMilli, formatPercentTr, formatRateMpct, hakedisStatusLabel, REPORT_KIND_LABELS, tevkifatLabel,
  type HakedisDetailBundle,
} from "@/lib/hakedis-calc";
import { formatDateTr } from "@/lib/format-tr";
import { isPayer, typeInfo } from "@/lib/hakedis-types";
import type { DraftApi } from "./usePeriodDraft";

export const DOCUMENTS = { icmal: "İcmal", yesil: "Yeşil defter", pursantaj: "Pursantaj tablosu", metraj: "Metraj cetveli", atasman: "Ataşman", fiyat: "Fiyat farkı", kesinti: "Kesinti tablosu", artis: "İş artışı / eksilişi", kapak: "Arka kapak ve imza" } as const;
export type DocumentKey = keyof typeof DOCUMENTS;

/** Bu dönemde içeriği olan belgeler; boş belge basılmaz. */
export function availableDocuments(bundle: HakedisDetailBundle): DocumentKey[] {
  const has = { pursantaj: bundle.measurements.some((row) => row.line_kind === "goturu"), metraj: Boolean(bundle.takeoffs?.length), atasman: Boolean(bundle.takeoffs?.some((row) => row.doc_no)), fiyat: Boolean(bundle.priceDiff?.rows.length), kesinti: Boolean(bundle.deductions?.length), artis: Boolean(bundle.changes?.some((row) => row.status === "onaylandi")) };
  return (Object.keys(DOCUMENTS) as DocumentKey[]).filter((key) => !(key in has) || has[key as keyof typeof has]);
}

export function HakedisDocument({ bundle, api, visible, selected, organizationName }: { bundle: HakedisDetailBundle; api: DraftApi; visible: boolean; selected: DocumentKey[]; organizationName?: string }) {
  const { contract, report, branding, measurements } = bundle, totals = api.parsed?.totals ?? bundle.totals, currency = contract.currency, info = typeInfo(contract), payer = isPayer(contract), signers = documentSigners(report, branding), company = branding.legal_name || organizationName || "";
  const money = (cents: number) => formatCents(cents, currency), minus = (cents: number) => formatDeductionCents(cents, currency), draft = !["onaylandi"].includes(report.status);
  const takeoffs = api.parsed?.takeoffs ?? bundle.takeoffs ?? [], deductions = api.parsed?.deductions ?? bundle.deductions ?? [], price = api.parsed?.priceDiff ?? bundle.priceDiff, changes = (bundle.changes ?? []).filter((row) => row.status === "onaylandi"), base = contract.base_amount_cents ?? contract.contract_amount_cents;
  const show = (key: DocumentKey) => selected.includes(key), lines = measurements.map((row, index) => ({ row, line: totals.lines[index] }));
  let order = 0;
  const part = (key: DocumentKey, title: string, body: ReactNode) => show(key) && <section className={`hk-part part-${key}`}><h3>{(order += 1)}. {title}</h3>{body}</section>;
  const icmal: Array<[string, string, string, boolean?]> = [
    ["Önceki hak edişler toplamı", "", money(totals.prevCumulativeCents)], ["Bu dönem yapılan iş", "", money(totals.currentGrossCents)], ["Toplam yapılan iş", formatPercentTr(totals.contractCompletionPct), money(totals.cumulativeGrossCents), true],
    ["Fiyat farkı", "", money(totals.priceDiffCents)], ["Bu dönem hak ediş tutarı (KDV matrahı)", "", money(totals.subtotalWithPriceDiffCents), true], ["Hesaplanan KDV", `%${totals.vatRate}`, money(totals.vatCents)],
    ["KDV tevkifatı", tevkifatLabel(totals.tevkifatNum), minus(totals.tevkifatCents)], ["Ödenecek KDV", "", money(totals.payableVatCents)], ["Teminat kesintisi", formatPercentTr(totals.retentionBps / 100), minus(totals.retentionCents)], ["Avans mahsubu", "", minus(totals.advanceDeductionCents)],
    ["Damga vergisi", formatRateMpct(totals.stampRateMpct), minus(totals.stampTaxCents)], ["Stopaj", formatRateMpct(totals.withholdingRateMpct), minus(totals.withholdingCents)], ["Ceza / SGK", "", minus(totals.penaltyDeductionCents)], ["Diğer kesintiler", deductions.length ? `${deductions.length} kalem` : "", minus(totals.extraDeductionsCents ?? 0)], ["Toplam kesinti", "", minus(totals.totalDeductionsCents), true],
  ];
  return <article className={`hk-print-sheet ${visible ? "" : "hk-print-only"}`}>
    <header className="hk-antet"><div>{branding.logo_data_url ? <img className="hk-antet-logo" src={branding.logo_data_url} alt={company || "Firma logosu"} /> : <strong>{company}</strong>}</div>
      <div className="hk-antet-info">{branding.logo_data_url && <strong>{company}</strong>}{(branding.tax_office || branding.tax_number) && <div>V.D.: {branding.tax_office || "—"} · VKN: {branding.tax_number || "—"}</div>}{branding.address && <div>{branding.address}</div>}{!payer && (branding.bank_name || branding.iban) && <div>{branding.bank_name ? `${branding.bank_name} · ` : ""}{formatIbanDisplay(branding.iban)}</div>}</div></header>
    <div className="hk-doc-banner">{info.document} — NO: {report.hakedis_no} ({REPORT_KIND_LABELS[report.report_kind ?? "ara"].toLocaleUpperCase("tr-TR")})</div>
    {draft && <p className="hk-doc-draft">Bu belge {hakedisStatusLabel(report.status).toLocaleLowerCase("tr-TR")} durumundadır; onaylı hak ediş yerine geçmez.</p>}
    <section className="hk-meta-grid">{([
      [contract.employer_type === "kamu" ? "İdare" : "İşveren", contract.employer_name], ["Sözleşme no / tarihi", `${contract.contract_no}${contract.contract_date ? ` / ${formatDateTr(contract.contract_date)}` : ""}`], [payer ? "Alt yüklenici / tedarikçi" : "Yüklenici", contract.contractor_name || company], ["İşveren VKN", contract.employer_tax_no || "—"],
      ["İşin adı", contract.title], ["Dönem", `${formatDateTr(report.period_start)} – ${formatDateTr(report.period_end)}`], ["Sözleşme bedeli", `${money(contract.contract_amount_cents)}${base !== contract.contract_amount_cents ? ` (ilk bedel ${money(base)})` : ""}`], ["Gerçekleşme / durum", `${formatPercentTr(totals.contractCompletionPct)} · ${hakedisStatusLabel(report.status)}`],
    ] as Array<[string, string]>).map(([label, value]) => <div className="hk-meta-row" key={label}><span>{label}</span><strong>{value}</strong></div>)}</section>

    {part("icmal", "Hak ediş icmali", <><table className="hk-table"><thead><tr><th>Kalem</th><th className="num">Oran / bilgi</th><th className="num">Tutar ({currency})</th></tr></thead><tbody>{icmal.map(([name, note, value, bold]) => <tr key={name} className={bold ? "strong" : ""}><td>{name}</td><td className="num">{note}</td><td className="num">{value}</td></tr>)}<tr className="total-row"><td>{totals.netPayableCents < 0 ? `İADE EDİLECEK TUTAR (${payer ? "alt yüklenici / tedarikçi iade eder" : "yüklenici iade eder"})` : "NET ÖDENECEK TUTAR"}</td><td /><td className="num">{money(Math.abs(totals.netPayableCents))}</td></tr></tbody></table>
      {(report.tax_source || report.notes) && <p className="hk-doc-note">{report.tax_source && <>Vergi oranlarının dayanağı: {report.tax_source}. </>}{report.notes && <>Dönem notu: {report.notes}</>}</p>}</>)}

    {part("yesil", "Yeşil defter", <table className="hk-table"><thead><tr><th>Poz no</th><th>İş kalemi</th><th>Birim</th><th className="num">Sözleşme</th><th className="num">Önceki</th><th className="num">Bu dönem</th><th className="num">Toplam</th><th className="num">Birim fiyat / bedel</th><th className="num">Toplam tutar</th></tr></thead><tbody>
      {lines.map(({ row, line }) => <tr key={row.boq_item_id}><td>{row.poz_no}</td><td>{row.description}</td><td>{row.unit}</td><td className="num">{formatMilli(row.contract_qty_milli)}</td><td className="num">{formatMilli(line.prevQtyMilli)}</td><td className="num">{formatMilli(line.currentQtyMilli)}</td><td className="num">{formatMilli(line.cumulativeQtyMilli)}</td><td className="num">{money(row.unit_price_cents)}</td><td className="num">{money(line.cumulativeAmountCents)}</td></tr>)}
      <tr className="total-row"><td colSpan={8}>Toplam</td><td className="num">{money(totals.cumulativeGrossCents)}</td></tr></tbody></table>)}

    {part("pursantaj", "Pursantaj ve ilerleme tablosu", <table className="hk-table"><thead><tr><th>İş grubu</th><th className="num">Bedel</th><th className="num">Pursantaj %</th><th className="num">Önceki %</th><th className="num">Bu dönem %</th><th className="num">Toplam %</th><th className="num">Bu dönem tutarı</th></tr></thead><tbody>
      {lines.filter(({ row }) => row.line_kind === "goturu").map(({ row, line }, _, all) => { const sum = all.reduce((total, item) => total + item.row.unit_price_cents, 0); return <tr key={row.boq_item_id}><td>{row.poz_no} · {row.description}</td><td className="num">{money(row.unit_price_cents)}</td><td className="num">{sum ? ((row.unit_price_cents / sum) * 100).toLocaleString("tr-TR", { maximumFractionDigits: 3 }) : "—"}</td><td className="num">{formatMilli(line.prevQtyMilli)}</td><td className="num">{formatMilli(line.currentQtyMilli)}</td><td className="num">{formatMilli(line.cumulativeQtyMilli)}</td><td className="num">{money(line.currentAmountCents)}</td></tr>; })}</tbody></table>)}

    {part("metraj", info.takeoff.title, <table className="hk-table"><thead><tr><th>Poz</th><th>{info.takeoff.place}</th>{info.takeoff.dims.map((name) => <th className="num" key={name}>{name}</th>)}<th className="num">Miktar</th></tr></thead><tbody>
      {lines.filter(({ row }) => takeoffs.some((item) => item.boq_item_id === row.boq_item_id)).flatMap(({ row, line }) => [...takeoffs.filter((item) => item.boq_item_id === row.boq_item_id).map((item, index) => <tr key={`${row.boq_item_id}-${index}`}><td>{index ? "" : row.poz_no}</td><td>{item.place || (index ? "" : row.description)}{item.is_minus ? " (minha)" : ""}</td>{[item.count_milli, item.width_milli, item.length_milli, item.height_milli].map((value, at) => <td className="num" key={at}>{value === null ? "" : formatMilli(value)}</td>)}<td className="num">{formatMilli(item.qty_milli)}</td></tr>), <tr key={`${row.boq_item_id}-t`} className="strong"><td colSpan={6}>{row.poz_no} toplamı</td><td className="num">{formatMilli(line.currentQtyMilli)} {row.unit}</td></tr>])}</tbody></table>)}

    {part("atasman", info.takeoff.doc === "Ataşman no" ? "Ataşman listesi" : `${info.takeoff.doc} listesi`, <table className="hk-table"><thead><tr><th>{info.takeoff.doc}</th><th>Tarih</th><th>Poz</th><th>{info.takeoff.place}</th><th className="num">Miktar</th></tr></thead><tbody>{takeoffs.filter((item) => item.doc_no).map((item, index) => { const row = measurements.find((entry) => entry.boq_item_id === item.boq_item_id); return <tr key={index}><td>{item.doc_no}</td><td>{item.measured_on ? formatDateTr(item.measured_on) : "—"}</td><td>{row?.poz_no} · {row?.description}</td><td>{item.place}</td><td className="num">{formatMilli(item.qty_milli)} {row?.unit}</td></tr>; })}</tbody></table>)}

    {part("fiyat", "Fiyat farkı hesabı", price ? <><table className="hk-table"><thead><tr><th>Girdi</th><th className="num">Ağırlık %</th><th className="num">Temel endeks</th><th className="num">Güncel endeks</th></tr></thead><tbody>{price.rows.map((row, index) => <tr key={index}><td>{row.name}</td><td className="num">{formatMilli(row.weightMilli)}</td><td className="num">{formatMilli(row.baseMilli)}</td><td className="num">{formatMilli(row.currentMilli)}</td></tr>)}<tr className="total-row"><td colSpan={3}>Fiyat farkı (esas tutar {money(price.basisCents ?? totals.currentGrossCents)}, çarpan {formatMilli(price.factorMilli)})</td><td className="num">{money(totals.priceDiffCents)}</td></tr></tbody></table>{price.method && <p className="hk-doc-note">Yöntem / dayanak: {price.method}</p>}</> : null)}

    {part("kesinti", "Diğer kesintiler tablosu", <table className="hk-table"><thead><tr><th>Kesinti</th><th>Açıklama</th><th className="num">Oran</th><th className="num">Tutar</th></tr></thead><tbody>{deductions.map((row, index) => <tr key={index}><td>{row.name}</td><td>{row.note}</td><td className="num">{row.rate_mpct === null ? "" : formatRateMpct(row.rate_mpct)}</td><td className="num">{money(row.amount_cents)}</td></tr>)}<tr className="total-row"><td colSpan={3}>Toplam</td><td className="num">{money(totals.extraDeductionsCents ?? 0)}</td></tr></tbody></table>)}

    {part("artis", "İş artışı ve eksilişi", <table className="hk-table"><thead><tr><th>Tarih</th><th>Gerekçe</th><th>Belge</th><th className="num">Ek süre (gün)</th><th className="num">Tutar</th></tr></thead><tbody>{changes.map((row) => <tr key={row.id}><td>{formatDateTr(row.change_date)}</td><td>{row.reason}</td><td>{row.document_ref || "—"}</td><td className="num">{row.extra_days || ""}</td><td className="num">{money(row.amount_cents)}</td></tr>)}</tbody></table>)}

    {show("kapak") && <section className="hk-signatures">{([["HAZIRLAYAN", signers.prepared, "Hak ediş hazırlama"], ["KONTROL EDEN", signers.checked, "Teknik / mali kontrol"], ["ONAYLAYAN", signers.approved, branding.signatory_title || "Yetkili onay"], [payer ? "ALT YÜKLENİCİ / TEDARİKÇİ" : contract.employer_type === "kamu" ? "İDARE" : "İŞVEREN", payer ? contract.contractor_name ?? "" : contract.employer_name, "Kaşe ve imza"]] as const).map(([title, name, role]) => <div className="hk-sig-col" key={title}><header>{title}</header><div className="hk-sig-person"><strong>{name}</strong> <small>{role}</small></div><div className="hk-sig-line">İmza / tarih</div></div>)}</section>}
  </article>;
}
