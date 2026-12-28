"use client";
import { useState } from "react";
import { DEDUCTION_CATEGORIES, formatCents, formatMilli, type DeductionCategory } from "@/lib/hakedis-calc";
import type { ContractSummary } from "@/lib/hakedis-filter";
import { counterparty, isPayer } from "@/lib/hakedis-types";
import { Empty, isLate, isOpen, type ContractRow, type ListData, type ReportRow } from "./shared";

type Row = ContractSummary<ContractRow, ReportRow>;
type Props = { data: ListData; rows: Row[]; currency: string; onOpen: (contractId: string, reportId?: string) => void; onFilter: (patch: Record<string, unknown>) => void };
const MONTHS = ["Oca", "Şub", "Mar", "Nis", "May", "Haz", "Tem", "Ağu", "Eyl", "Eki", "Kas", "Ara"];
const short = (cents: number) => { const value = cents / 100; return Math.abs(value) >= 1e6 ? `${(value / 1e6).toLocaleString("tr-TR", { maximumFractionDigits: 1 })} mn` : Math.abs(value) >= 1e3 ? `${(value / 1e3).toLocaleString("tr-TR", { maximumFractionDigits: 0 })} bin` : value.toLocaleString("tr-TR", { maximumFractionDigits: 0 }); };

/** Bütün sayılar kayıtlı hak ediş, alacak ve borçlardan gelir; kayıt yoksa grafik yerine bunu söyler. */
export function HakedisDashboard({ data, rows, currency, onOpen, onFilter }: Props) {
  const money = (cents: number) => formatCents(cents, currency), list = rows.filter((row) => row.contract.currency === currency), income = list.filter((row) => !isPayer(row.contract)), outgo = list.filter((row) => isPayer(row.contract));
  const ids = new Set(list.map((row) => row.contract.id)), balances = data.balances.filter((row) => ids.has(row.contract_id)), sum = (side: string, pick: (row: ListData["balances"][number]) => number) => balances.filter((row) => row.side === side).reduce((total, row) => total + pick(row), 0);
  const left = (row: ListData["balances"][number]) => (isOpen(row) ? row.amount_cents - row.paid_cents : 0), late = (row: ListData["balances"][number]) => (isLate(row, data.today) ? row.amount_cents - row.paid_cents : 0);
  const waiting = list.flatMap((row) => row.reports.filter((report) => report.status === "onay_bekliyor").map((report) => ({ row, report }))), remaining = income.filter((row) => row.contract.status === "aktif").reduce((total, row) => total + row.leftCents, 0);
  const collected = sum("alacak", (row) => row.paid_cents), paid = sum("borc", (row) => row.paid_cents);

  const approved = list.flatMap((row) => row.reports.filter((report) => report.status === "onaylandi").map((report) => ({ payer: isPayer(row.contract), month: report.period_end.slice(0, 7), cents: report.totals.subtotalWithPriceDiffCents, totals: report.totals })));
  const lastMonth = approved.map((item) => item.month).sort().at(-1) ?? data.today.slice(0, 7), months = Array.from({ length: 12 }, (_, index) => { const date = new Date(Date.UTC(Number(lastMonth.slice(0, 4)), Number(lastMonth.slice(5, 7)) - 12 + index, 1)); return date.toISOString().slice(0, 7); });
  const series = months.map((month) => ({ month, income: approved.filter((item) => item.month === month && !item.payer).reduce((total, item) => total + item.cents, 0), outgo: approved.filter((item) => item.month === month && item.payer).reduce((total, item) => total + item.cents, 0) }));

  const own = approved.filter((item) => !item.payer), add = (pick: (totals: ReportRow["totals"]) => number) => own.reduce((total, item) => total + pick(item.totals), 0), extra = new Map<string, number>();
  for (const row of data.deductionTotals.filter((item) => item.currency === currency && item.party_role !== "odeyen")) { const label = DEDUCTION_CATEGORIES[row.category as DeductionCategory] ?? "Diğer"; extra.set(label, (extra.get(label) ?? 0) + row.cents); }
  const deductions = [["KDV tevkifatı", add((t) => t.tevkifatCents)], ["Teminat", add((t) => t.retentionCents)], ["Avans mahsubu", add((t) => t.advanceDeductionCents)], ["Damga vergisi", add((t) => t.stampTaxCents)], ["Stopaj", add((t) => t.withholdingCents)], ["Ceza / SGK", add((t) => t.penaltyDeductionCents)], ...extra].map(([name, cents]) => ({ name: String(name), cents: Number(cents) })).filter((row) => row.cents > 0).sort((a, b) => b.cents - a.cents);
  const parents = income.map((row) => { const subs = outgo.filter((sub) => sub.contract.parent_contract_id === row.contract.id); return { row, subs: subs.length, cost: subs.reduce((total, sub) => total + sub.doneCents, 0) }; }).filter((item) => item.subs > 0);
  const overruns = data.pozOverruns.filter((item) => ids.has(item.contract_id)), progress = list.filter((row) => row.contract.status === "aktif" && row.contract.contract_amount_cents > 0).sort((a, b) => b.pct - a.pct).slice(0, 8);

  if (!data.contracts.length) return <section className="hk-card"><h2>Pano</h2><Empty>Veri yok. İlk sözleşmeyi açıp hak ediş onayladığınızda ilerleme, tahsilat ve kesinti özeti burada görünür.</Empty></section>;
  return <div className="hk-stack">
    <section className="hk-stats" aria-label="Özet">
      <button type="button" onClick={() => onFilter({ role: "alacakli", status: "aktif" })}><span>Kalan iş</span><strong>{money(remaining)}</strong><small>{income.filter((row) => row.contract.status === "aktif").length} devam eden sözleşme</small></button>
      <button type="button" onClick={() => onFilter({ report: "onay_bekliyor" })}><span>Onay bekleyen</span><strong>{waiting.length}</strong><small>{money(waiting.reduce((total, item) => total + item.report.totals.netPayableCents, 0))}</small></button>
      <button type="button" onClick={() => onFilter({ role: "alacakli", late: true })}><span>Tahsil edilmeyen</span><strong>{money(sum("alacak", left))}</strong><small className={sum("alacak", late) ? "bad" : ""}>Geciken: {money(sum("alacak", late))}</small></button>
      <button type="button" onClick={() => onFilter({ role: "odeyen" })}><span>Ödenecek (taşeron, tedarikçi)</span><strong>{money(sum("borc", left))}</strong><small className={sum("borc", late) ? "bad" : ""}>Geciken: {money(sum("borc", late))}</small></button>
      <div><span>Tahsil edilen − ödenen</span><strong>{money(collected - paid)}</strong><small>Alınan {money(collected)} · ödenen {money(paid)}</small></div>
    </section>
    {waiting.length > 0 && <section className="hk-card"><div className="hk-card-head"><h2>Onay bekleyenler</h2></div>{waiting.slice(0, 6).map(({ row, report }) => <button type="button" className="hk-line link" key={report.id} onClick={() => onOpen(row.contract.id, report.id)}><span><b>{row.contract.contract_no} · No {report.hakedis_no}</b><small>{counterparty(row.contract)} · Hazırlayan: {report.prepared_by_name ?? "—"}</small></span><strong>{money(report.totals.netPayableCents)}</strong></button>)}</section>}
    <div className="hk-two">
      <section className="hk-card"><div className="hk-card-head"><h2>Aylık onaylı hak ediş</h2><span className="hk-muted">KDV hariç, son 12 ay, {currency}</span></div>{approved.length ? <MonthChart series={series} money={money} /> : <Empty>Veri yok. Onaylı hak ediş bulunmuyor.</Empty>}</section>
      <section className="hk-card"><div className="hk-card-head"><h2>Kesinti dağılımı</h2><span className="hk-muted">Onaylı, alacaklı olduğumuz işler</span></div>{deductions.length ? <Bars rows={deductions.map((row) => ({ ...row, share: row.cents / deductions[0].cents, text: money(row.cents) }))} /> : <Empty>Veri yok. Onaylı kesinti bulunmuyor.</Empty>}</section>
    </div>
    <div className="hk-two">
      <section className="hk-card"><div className="hk-card-head"><h2>Sözleşme ilerlemesi</h2></div>{progress.length ? progress.map((row) => <button type="button" className="hk-progress" key={row.contract.id} onClick={() => onOpen(row.contract.id)}><span><b>{row.contract.contract_no}</b> {row.contract.title}</span><em>%{row.pct.toLocaleString("tr-TR")}</em><i><u className={row.pct > 100 ? "over" : ""} style={{ width: `${Math.min(100, row.pct)}%` }} /></i><small>Kalan {money(row.leftCents)}</small></button>) : <Empty>Veri yok. Bedeli girilmiş devam eden sözleşme bulunmuyor.</Empty>}</section>
      <section className="hk-card"><div className="hk-card-head"><h2>İşverenden alınan, taşerona ödenen</h2><span className="hk-muted">Onaylı iş tutarları</span></div>{parents.length ? <div className="hk-table-wrap"><table className="hk-table"><thead><tr><th>Ana iş</th><th className="num">İşveren</th><th className="num">Taşeron</th><th className="num">Fark</th></tr></thead><tbody>{parents.map(({ row, cost, subs }) => <tr key={row.contract.id}><td><b>{row.contract.contract_no}</b><small className="hk-why">{subs} alt sözleşme</small></td><td className="num">{money(row.doneCents)}</td><td className="num">{money(cost)}</td><td className="num"><b>{money(row.doneCents - cost)}</b></td></tr>)}</tbody></table></div> : <Empty>Veri yok. Taşeron sözleşmesini açarken “Bağlı olduğu ana iş” seçildiğinde fark burada hesaplanır.</Empty>}</section>
    </div>
    <section className="hk-card"><div className="hk-card-head"><h2>Sözleşme miktarını aşan pozlar</h2></div>{overruns.length ? <div className="hk-table-wrap"><table className="hk-table"><thead><tr><th>Sözleşme</th><th>Poz</th><th className="num">Sözleşme</th><th className="num">Yapılan</th><th className="num">Oran</th></tr></thead><tbody>{overruns.map((item) => <tr key={item.id}><td>{data.contracts.find((row) => row.id === item.contract_id)?.contract_no}</td><td><b>{item.poz_no}</b> {item.description}</td><td className="num">{formatMilli(item.contract_qty_milli)} {item.unit}</td><td className="num">{formatMilli(item.done_milli)}</td><td className="num hk-over">{item.contract_qty_milli ? `%${((item.done_milli / item.contract_qty_milli) * 100).toLocaleString("tr-TR", { maximumFractionDigits: 1 })}` : "Sözleşme dışı"}</td></tr>)}</tbody></table></div> : <Empty>Onaylı hak edişlerde sözleşme miktarını aşan poz yok.</Empty>}</section>
  </div>;
}

function Bars({ rows }: { rows: Array<{ name: string; share: number; text: string }> }) {
  return <ul className="hk-bars">{rows.map((row) => <li key={row.name}><span>{row.name}</span><b>{row.text}</b><i><u style={{ width: `${Math.max(1, row.share * 100)}%` }} /></i></li>)}</ul>;
}

function MonthChart({ series, money }: { series: Array<{ month: string; income: number; outgo: number }>; money: (cents: number) => string }) {
  const [active, setActive] = useState<number | null>(null), width = 640, height = 220, base = 184, step = (width - 56) / series.length, both = series.some((item) => item.outgo) && series.some((item) => item.income);
  const top = Math.max(1, ...series.flatMap((item) => [item.income, item.outgo])), power = 10 ** Math.floor(Math.log10(top)), max = [1, 2, 2.5, 5, 10].map((n) => n * power).find((value) => value >= top) ?? top, y = (value: number) => (Math.max(0, value) / max) * 160;
  const label = (month: string) => `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`, item = active === null ? null : series[active];
  const bar = (x: number, w: number, value: number, name: string) => { const h = y(value), r = Math.min(4, h, w / 2); return value > 0 && <path className={name} d={`M${x} ${base}v${-(h - r)}q0 ${-r} ${r} ${-r}h${w - 2 * r}q${r} 0 ${r} ${r}v${h - r}z`} />; };
  return <figure className="hk-chart">
    {both && <div className="hk-legend"><span><i className="income" />İşverenden alınan</span><span><i className="outgo" />Taşerona, tedarikçiye</span></div>}
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Aylık onaylı hak ediş tutarları">
      {[0, 0.5, 1].map((part) => <g key={part}><line x1="52" x2={width} y1={base - part * 160} y2={base - part * 160} /><text x="46" y={base - part * 160 + 4} textAnchor="end">{short(max * part)}</text></g>)}
      {series.map((row, index) => { const x = 56 + index * step, w = both ? Math.min(20, step * 0.36) : Math.min(28, step * 0.6), start = x + (step - (both ? w * 2 + 2 : w)) / 2; return <g key={row.month} className={active === index ? "active" : ""} tabIndex={0} role="img" aria-label={`${label(row.month)}: işverenden ${money(row.income)}, taşerona ${money(row.outgo)}`} onMouseEnter={() => setActive(index)} onMouseLeave={() => setActive(null)} onFocus={() => setActive(index)} onBlur={() => setActive(null)}><rect x={x} y="16" width={step} height={base - 16} className="hit" />{both ? <>{bar(start, w, row.income, "income")}{bar(start + w + 2, w, row.outgo, "outgo")}</> : bar(start, w, row.income || row.outgo, row.outgo ? "outgo" : "income")}<text x={x + step / 2} y={base + 20} textAnchor="middle">{MONTHS[Number(row.month.slice(5, 7)) - 1]}</text></g>; })}
    </svg>
    <figcaption role="status">{item ? <><b>{label(item.month)}</b> · işverenden {money(item.income)}{item.outgo ? ` · taşerona ${money(item.outgo)}` : ""}</> : "Ay üzerine gelin veya dokunun."}</figcaption>
    <details className="hk-details"><summary>Tablo olarak göster</summary><table className="hk-table"><thead><tr><th>Ay</th><th className="num">İşverenden</th><th className="num">Taşerona</th></tr></thead><tbody>{series.map((row) => <tr key={row.month}><td>{label(row.month)}</td><td className="num">{money(row.income)}</td><td className="num">{money(row.outgo)}</td></tr>)}</tbody></table></details>
  </figure>;
}
