"use client";
import { useEffect, useState } from "react";
import { errorText, formatDateTr } from "@/lib/format-tr";
import { organizationFetch } from "@/lib/org-client";
import "./service-report.css";

type Report = {
  range: { from: string; to: string };
  jobs: { opened: number; completed: number; firstTime: number; averageDays: number | null; open: number; late: number };
  quotes: { sent: number; accepted: number; totalCents: number };
  money: { serviceCents: number; progressCents: number; collectedCents: number; expenseCents: number; netCents: number };
  months: { month: string; collected_cents: number; expense_cents: number }[];
  people: { name: string; completed: number; late: number }[];
  aging: { bucket: string; cents: number; n: number }[];
};
const money = (cents: number) => (cents / 100).toLocaleString("tr-TR", { style: "currency", currency: "TRY" });
const share = (part: number, whole: number) => (whole ? `%${Math.round((part / whole) * 100)}` : "Veri yok");
const BUCKETS = [["guncel", "Vadesi gelmemiş veya bugün"], ["g30", "1-30 gün"], ["g60", "31-60 gün"], ["g90", "61-90 gün"], ["g90ustu", "90 günden fazla"]] as const;
const PERIODS = [["ay", "Bu ay"], ["hafta", "Son 7 gün"], ["gun", "Bugün"], ["ozel", "Tarih aralığı"]] as const;
const monthName = (month: string) => new Date(`${month}-15T12:00:00Z`).toLocaleDateString("tr-TR", { month: "long", year: "numeric" });

/** Servis firması raporu: iş, teklif, tahsilat, alacak yaşı ve ekip. Tutarlar servis ve muhasebe kayıtlarından gelir. */
export function ServiceReport({ organizationId, compact = false }: { organizationId: string; compact?: boolean }) {
  const [period, setPeriod] = useState("ay"), [from, setFrom] = useState(""), [to, setTo] = useState("");
  const [data, setData] = useState<Report | null>(null), [error, setError] = useState("");
  const ready = period !== "ozel" || (from && to && from <= to);
  useEffect(() => {
    if (!ready) return;
    let alive = true;
    const query = `donem=${period}${period === "ozel" ? `&baslangic=${from}&bitis=${to}` : ""}`;
    organizationFetch(`/api/service/report?${query}`, {}, organizationId).then(async (response) => {
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Rapor alınamadı.");
      if (alive) { setData(body); setError(""); }
    }).catch((e) => { if (alive) setError(errorText(e, "Rapor alınamadı.")); });
    return () => { alive = false; };
  }, [organizationId, period, from, to, ready]);
  if (error) return <p className="sr-alert" role="alert">{error}</p>;
  if (!data) return <p role="status">Rapor hazırlanıyor…</p>;
  const cash = <dl className="sr-kpis" aria-label="Para">
    <div><dt>Tahsilat</dt><dd>{money(data.money.collectedCents)}</dd><dd className="sub">Servis {money(data.money.serviceCents)} · Hak ediş {money(data.money.progressCents)}</dd></div>
    <div><dt>Gider</dt><dd>{money(data.money.expenseCents)}</dd><dd className="sub">Kasaya işlenen giderler</dd></div>
    <div><dt>Net</dt><dd>{money(data.money.netCents)}</dd><dd className="sub">Tahsilat eksi gider</dd></div>
  </dl>;
  if (compact) return <section className="sr-card"><h3>Bu ayın tahsilat ve gideri</h3>{cash}<p><a href="/servis/kasa">Kasa hareketlerini aç</a></p></section>;
  const late = data.aging.filter((row) => row.bucket !== "guncel").reduce((sum, row) => sum + row.cents, 0);
  return <div className="sr-report">
    <div className="sr-bar">
      <div role="group" aria-label="Dönem">{PERIODS.map(([key, label]) => <button key={key} type="button" aria-pressed={period === key} onClick={() => setPeriod(key)}>{label}</button>)}</div>
      {period === "ozel" && <div className="sr-dates"><label>Başlangıç<input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} /></label><label>Bitiş<input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} /></label></div>}
      <button type="button" className="sr-print" onClick={() => window.print()}>Yazdır / PDF</button>
    </div>
    <p className="sr-range">{formatDateTr(data.range.from)} - {formatDateTr(data.range.to)}</p>
    {cash}
    <dl className="sr-kpis" aria-label="İşler">
      <div><dt>Yeni talep</dt><dd>{data.jobs.opened}</dd><dd className="sub">{data.jobs.open} iş açık, {data.jobs.late} iş gecikti</dd></div>
      <div><dt>Teklif dönüşümü</dt><dd>{share(data.quotes.accepted, data.quotes.sent)}</dd><dd className="sub">{data.quotes.sent} teklifin {data.quotes.accepted} tanesi onaylandı</dd></div>
      <div><dt>İlk seferde çözüm</dt><dd>{share(data.jobs.firstTime, data.jobs.completed)}</dd><dd className="sub">{data.jobs.completed} biten işin {data.jobs.firstTime} tanesi tek ziyarette, tekrar servis açılmadan kapandı</dd></div>
      <div><dt>Ortalama tamamlama</dt><dd>{data.jobs.averageDays === null ? "Veri yok" : `${data.jobs.averageDays.toLocaleString("tr-TR")} gün`}</dd><dd className="sub">Talepten iş bitimine</dd></div>
    </dl>
    <div className="sr-columns">
      <section className="sr-card"><h3>Alacak yaşlandırma</h3><table><thead><tr><th>Gecikme</th><th className="num">Kayıt</th><th className="num">Kalan</th></tr></thead><tbody>
        {BUCKETS.map(([key, label]) => { const row = data.aging.find((entry) => entry.bucket === key); return <tr key={key}><td>{label}</td><td className="num">{row?.n ?? 0}</td><td className="num">{money(row?.cents ?? 0)}</td></tr>; })}
      </tbody><tfoot><tr><th colSpan={2}>Vadesi geçen toplam</th><th className="num">{money(late)}</th></tr></tfoot></table></section>
      <section className="sr-card"><h3>Son 6 ay</h3>{data.months.length ? <table><thead><tr><th>Ay</th><th className="num">Tahsilat</th><th className="num">Gider</th></tr></thead><tbody>{data.months.map((row) => <tr key={row.month}><td>{monthName(row.month)}</td><td className="num">{money(row.collected_cents)}</td><td className="num">{money(row.expense_cents)}</td></tr>)}</tbody></table> : <p>Henüz tahsilat veya gider kaydı yok.</p>}</section>
      <section className="sr-card"><h3>Biten işler</h3>{data.people.length ? <table><thead><tr><th>Sorumlu</th><th className="num">Biten</th><th className="num">Tarihinden geç</th></tr></thead><tbody>{data.people.map((row) => <tr key={row.name}><td>{row.name}</td><td className="num">{row.completed}</td><td className="num">{row.late}</td></tr>)}</tbody></table> : <p>Bu dönemde biten iş yok.</p>}</section>
    </div>
  </div>;
}
