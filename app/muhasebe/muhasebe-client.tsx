"use client";

import { Fragment, useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import CorporateShell from "@/components/CorporateShell";
import { organizationFetch, rememberOrganization } from "@/lib/org-client";
import { goToLogin } from "@/lib/workspace-navigation";
import { errorText, formatDateTr, todayTr } from "@/lib/format-tr";
import { centsToInput, moneyToCents } from "@/lib/money-input";
import "./muhasebe.css";

type Receivable = {
  id: string; source_type: string; source_id: string; debtor_name: string; description: string; currency: string;
  amount_cents: number; paid_cents: number; remaining_cents: number; due_date: string | null; status: string; overdue: boolean;
};
type Payment = {
  id: string; debtor_name: string; receivable_description: string; currency: string; amount_cents: number;
  method: string; paid_on: string; note: string; actor_name: string | null; voided: number;
};
type ServiceInvoice = { id: string; order_number: string; title: string; customer_name: string; stage: string; quote_cents: number; paid_cents: number };
type Summary = {
  total_cents: number; paid_cents: number; remaining_cents: number; open_count: number; overdue_count: number; service_remaining_cents: number; service_open_count: number; today: string;
  other_currencies: { currency: string; remaining_cents: number }[];
};
type Payable = Omit<Receivable, "debtor_name"> & { creditor_name: string };
type PayablePayment = { id: string; amount_cents: number; method: string; paid_on: string; note: string; creditor_name: string; currency: string; actor_name: string | null; voided: number };
type Snapshot = { payables: Payable[]; payableTotals: { currency: string; remaining_cents: number; open_count: number; overdue_count: number }[]; payablePayments: PayablePayment[]; receivables: Receivable[]; payments: Payment[]; serviceInvoices: ServiceInvoice[]; summary: Summary; canEdit: boolean; organization: { id: string; name: string } };

const METHODS: Record<string, string> = { havale: "Havale", eft: "EFT", nakit: "Nakit", kart: "Kart", cek: "Çek", senet: "Senet", diger: "Diğer" };
const money = (cents: number, currency = "TRY") => new Intl.NumberFormat("tr-TR", { style: "currency", currency, minimumFractionDigits: 2 }).format((cents || 0) / 100);
const newRequest = () => crypto.randomUUID();

export default function MuhasebeClient() {
  const [data, setData] = useState<Snapshot | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<{ kind: "pay" | "void" | "debt"; id: string } | null>(null);
  const [onlyOpen, setOnlyOpen] = useState(true);
  // Aynı form yeniden gönderilirse (çift tıklama, kopan bağlantı) sunucu ikinci kayıt açmaz.
  const requestId = useRef("");

  const load = useCallback(async () => {
    try {
      const response = await organizationFetch("/api/receivables");
      if (response.status === 401) return goToLogin();
      const body = (await response.json()) as Snapshot & { error?: string };
      if (!response.ok) throw new Error(body.error || "Muhasebe kayıtları alınamadı.");
      rememberOrganization(body.organization.id);
      setData(body);
    } catch (e) { setError(errorText(e, "Muhasebe kayıtları alınamadı.")); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  function toggle(kind: "pay" | "void" | "debt", id: string) {
    requestId.current = newRequest();
    setError(""); setNotice("");
    setOpen((current) => (current?.kind === kind && current.id === id ? null : { kind, id }));
  }

  async function send(body: Record<string, unknown>, done: string, path = "/api/receivables") {
    if (busy || !data) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await organizationFetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, data.organization.id);
      const result = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(result.error || "İşlem kaydedilemedi.");
      setNotice(done); setOpen(null);
      await load();
    } catch (e) { setError(errorText(e, "İşlem kaydedilemedi.")); } finally { setBusy(false); }
  }

  function payDebt(event: FormEvent<HTMLFormElement>, row: Payable) {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>, cents = moneyToCents(fields.amount);
    if (!cents) { setError("Ödeme tutarını 10.000 veya 10.000,50 biçiminde yazın."); return; }
    void send({ action: "pay_payable", payableId: row.id, amountCents: cents, method: fields.method, paidOn: fields.paidOn, note: fields.note, requestId: requestId.current }, "Ödeme kaydedildi.", "/api/hakedis");
  }

  function pay(event: FormEvent<HTMLFormElement>, row: Receivable) {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    const cents = moneyToCents(fields.amount);
    if (!cents) { setError("Tutarı 10.000 veya 10.000,50 biçiminde yazın."); return; }
    if (cents > row.remaining_cents) { setError(`Tahsilat kalan alacağı aşamaz. Kalan: ${money(row.remaining_cents, row.currency)}`); return; }
    void send({ action: "add", receivable_id: row.id, amount_cents: cents, method: fields.method, paid_on: fields.paidOn, note: fields.note, request_id: requestId.current }, `${money(cents, row.currency)} tahsilat kaydedildi.`);
  }

  const rows = data?.receivables.filter((row) => !onlyOpen || row.remaining_cents > 0) ?? [];
  const summary = data?.summary;

  return (
    <CorporateShell activeHref="/muhasebe" title="Muhasebe" organizationName={data?.organization.name}>
      <main className="mh-wrap">
        <header className="mh-top">
          <h1>Muhasebe</h1>
          <p>Onaylı hak ediş alacakları, tahsilatlar ve servis işlerinin fatura taslakları</p>
        </header>
        {error && <p role="alert" className="mh-note bad">{error}</p>}
        {notice && <p role="status" className="mh-note ok">{notice}</p>}
        {!data && !error && <p role="status">Kayıtlar yükleniyor…</p>}

        {data && summary && <>
          <dl className="mh-kpis" aria-label="Alacak özeti">
            <div><dt>Kalan alacak</dt><dd>{money(summary.remaining_cents + summary.service_remaining_cents)}</dd><dd className="mh-sub">Hak ediş ve servis toplamı</dd></div>
            <div><dt>Servis işlerinden kalan</dt><dd>{money(summary.service_remaining_cents)}</dd><dd className="mh-sub">{summary.service_open_count} iş</dd></div>
            <div><dt>Hak edişlerden kalan</dt><dd>{money(summary.remaining_cents)}</dd><dd className="mh-sub">{money(summary.total_cents)} alacağın {money(summary.paid_cents)} kadarı tahsil edildi</dd>{summary.other_currencies.map((c) => <dd key={c.currency} className="mh-sub">{money(c.remaining_cents, c.currency)}</dd>)}</div>
            <div><dt>Ödenecekler</dt><dd>{money(data.payableTotals.find((row) => row.currency === "TRY")?.remaining_cents ?? 0)}</dd><dd className={`mh-sub ${data.payableTotals.some((row) => row.overdue_count) ? "late" : ""}`}>{data.payableTotals.some((row) => row.overdue_count) ? `${data.payableTotals.reduce((sum, row) => sum + row.overdue_count, 0)} borcun vadesi geçti` : "Taşeron ve tedarikçi borcu; alacaktan ayrı"}</dd>{data.payableTotals.filter((row) => row.currency !== "TRY").map((row) => <dd key={row.currency} className="mh-sub">{money(row.remaining_cents, row.currency)}</dd>)}</div>
            <div><dt>Açık hak ediş alacağı</dt><dd>{summary.open_count}</dd><dd className={`mh-sub ${summary.overdue_count ? "late" : ""}`}>{summary.overdue_count ? `${summary.overdue_count} kaydın vadesi geçti` : "Vadesi geçen yok"}</dd></div>
          </dl>

          <section className="mh-card" aria-labelledby="mh-alacak">
            <div className="mh-card-head">
              <h2 id="mh-alacak">Hak ediş ve teminat alacakları</h2>
              <label className="mh-check"><input type="checkbox" checked={onlyOpen} onChange={(e) => setOnlyOpen(e.target.checked)} /> Yalnız açık kayıtlar</label>
            </div>
            {!rows.length ? <p className="mh-empty">{data.receivables.length ? "Açık alacak yok." : "Henüz alacak yok. Hak ediş onaylandığında kayıt burada kendiliğinden oluşur."}</p> : (
              <table className="mh-table">
                <thead><tr><th>Borçlu</th><th>Vade</th><th className="num">Tutar</th><th className="num">Tahsil</th><th className="num">Kalan</th><th>Durum</th><th><span className="sr-only">İşlem</span></th></tr></thead>
                <tbody>{rows.map((row) => <Fragment key={row.id}>
                  <tr>
                    <td data-label="Borçlu"><span><strong>{row.debtor_name}</strong>{row.source_type === "hakedis" ? <a href={`/hakedis?report=${encodeURIComponent(row.source_id)}`}>{row.description}</a> : <small>{row.description}</small>}</span></td>
                    <td data-label="Vade">{row.due_date ? formatDateTr(row.due_date) : "Belirtilmedi"}</td>
                    <td data-label="Tutar" className="num">{money(row.amount_cents, row.currency)}</td>
                    <td data-label="Tahsil" className="num">{money(row.paid_cents, row.currency)}</td>
                    <td data-label="Kalan" className="num"><strong>{money(row.remaining_cents, row.currency)}</strong></td>
                    <td data-label="Durum"><span className={`mh-badge ${row.status === "odendi" ? "ok" : row.overdue ? "bad" : "warn"}`}>{row.status === "odendi" ? "Ödendi" : row.overdue ? "Vadesi geçti" : row.status === "kismi" ? "Kısmen ödendi" : "Açık"}</span></td>
                    <td className="mh-act">{data.canEdit && row.remaining_cents > 0 && <button type="button" className="mh-btn" aria-expanded={open?.kind === "pay" && open.id === row.id} onClick={() => toggle("pay", row.id)}>Tahsilat gir</button>}</td>
                  </tr>
                  {open?.kind === "pay" && open.id === row.id && <tr className="mh-form-row"><td colSpan={7}>
                    <form className="mh-form" onSubmit={(e) => pay(e, row)}>
                      <label>Tutar ({row.currency === "TRY" ? "TL" : row.currency})<input name="amount" inputMode="decimal" required defaultValue={centsToInput(row.remaining_cents)} /></label>
                      <label>Yöntem<select name="method" defaultValue="havale">{Object.entries(METHODS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
                      <label>Tarih<input name="paidOn" type="date" required max={todayTr()} defaultValue={todayTr()} /></label>
                      <label className="wide">Dekont no / açıklama<input name="note" maxLength={300} /></label>
                      <button className="mh-btn" disabled={busy}>Tahsilatı kaydet</button>
                      <button type="button" className="mh-btn sec" disabled={busy} onClick={() => setOpen(null)}>Vazgeç</button>
                    </form>
                  </td></tr>}
                </Fragment>)}</tbody>
              </table>
            )}
          </section>

          <section className="mh-card" aria-labelledby="mh-odenecek">
            <div className="mh-card-head"><h2 id="mh-odenecek">Ödenecekler</h2><span className="mh-sub">Taşeron, tedarikçi ve iade borçları</span></div>
            {!data.payables.some((row) => !onlyOpen || row.remaining_cents > 0) ? <p className="mh-empty">{data.payables.length ? "Açık borç yok." : "Borç kaydı yok. Ödeyen taraf olduğunuz hak ediş onaylandığında burada görünür."}</p> : (
              <table className="mh-table">
                <thead><tr><th>Alacaklı</th><th>Vade</th><th className="num">Tutar</th><th className="num">Ödenen</th><th className="num">Kalan</th><th>Durum</th><th><span className="sr-only">İşlem</span></th></tr></thead>
                <tbody>{data.payables.filter((row) => !onlyOpen || row.remaining_cents > 0).map((row) => <Fragment key={row.id}>
                  <tr>
                    <td data-label="Alacaklı"><span><strong>{row.creditor_name}</strong>{row.source_type === "hakedis" ? <a href={`/hakedis?report=${encodeURIComponent(row.source_id)}`}>{row.description}</a> : <small>{row.description}</small>}</span></td>
                    <td data-label="Vade">{row.due_date ? formatDateTr(row.due_date) : "Belirtilmedi"}</td>
                    <td data-label="Tutar" className="num">{money(row.amount_cents, row.currency)}</td>
                    <td data-label="Ödenen" className="num">{money(row.paid_cents, row.currency)}</td>
                    <td data-label="Kalan" className="num"><strong>{money(row.remaining_cents, row.currency)}</strong></td>
                    <td data-label="Durum"><span className={`mh-badge ${row.status === "odendi" ? "ok" : row.overdue ? "bad" : "warn"}`}>{row.status === "odendi" ? "Ödendi" : row.overdue ? "Vadesi geçti" : row.status === "kismi" ? "Kısmen ödendi" : "Açık"}</span></td>
                    <td className="mh-act">{data.canEdit && row.remaining_cents > 0 && <button type="button" className="mh-btn" aria-expanded={open?.kind === "debt" && open.id === row.id} onClick={() => toggle("debt", row.id)}>Ödeme gir</button>}</td>
                  </tr>
                  {open?.kind === "debt" && open.id === row.id && <tr className="mh-form-row"><td colSpan={7}>
                    <form className="mh-form" onSubmit={(e) => payDebt(e, row)}>
                      <label>Tutar ({row.currency === "TRY" ? "TL" : row.currency})<input name="amount" inputMode="decimal" required defaultValue={centsToInput(row.remaining_cents)} /></label>
                      <label>Yöntem<select name="method" defaultValue="havale">{Object.entries(METHODS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
                      <label>Tarih<input name="paidOn" type="date" required max={todayTr()} defaultValue={todayTr()} /></label>
                      <label className="wide">Dekont no / açıklama<input name="note" maxLength={300} /></label>
                      <button className="mh-btn" disabled={busy}>Ödemeyi kaydet</button>
                      <button type="button" className="mh-btn sec" disabled={busy} onClick={() => setOpen(null)}>Vazgeç</button>
                    </form>
                  </td></tr>}
                </Fragment>)}</tbody>
              </table>
            )}
            {data.payablePayments.length > 0 && <details><summary>Yapılan ödemeler ({data.payablePayments.length})</summary><ul>{data.payablePayments.map((row) => <li key={row.id}>{formatDateTr(row.paid_on)} · {row.creditor_name} · <strong>{money(row.amount_cents, row.currency)}</strong> · {METHODS[row.method] ?? row.method}{row.note ? ` · ${row.note}` : ""}{row.voided ? " · İptal edildi" : ""}</li>)}</ul><p className="mh-sub">Ödeme iptali, hak ediş sözleşmesinin “Hareketler” bölümünden yapılır.</p></details>}
          </section>

          <section className="mh-card" aria-labelledby="mh-servis">
            <h2 id="mh-servis">Müşterinin onayladığı servis işleri</h2>
            {!data.serviceInvoices.length ? <p className="mh-empty">Faturaya hazır servis işi yok. Müşteri iş raporunu onayladığında burada görünür.</p> : (
              <table className="mh-table">
                <thead><tr><th>İş no</th><th>Müşteri ve iş</th><th className="num">Tutar</th><th className="num">Tahsil</th><th className="num">Kalan</th><th><span className="sr-only">Fatura taslağı</span></th></tr></thead>
                <tbody>{data.serviceInvoices.map((job) => <tr key={job.id}>
                  <td data-label="İş no">{job.order_number}</td>
                  <td data-label="Müşteri"><span><strong>{job.customer_name || "Müşteri belirtilmedi"}</strong><small>{job.title}</small></span></td>
                  <td data-label="Tutar" className="num">{money(job.quote_cents)}</td>
                  <td data-label="Tahsil" className="num">{money(job.paid_cents)}</td>
                  <td data-label="Kalan" className="num"><strong>{money(Math.max(0, job.quote_cents - job.paid_cents))}</strong></td>
                  <td className="mh-act"><a className="mh-btn sec" download href={`/api/receivables/invoice?id=${encodeURIComponent(job.id)}&organizationId=${encodeURIComponent(data.organization.id)}`}>Fatura taslağı (XML)</a></td>
                </tr>)}</tbody>
              </table>
            )}
            <p className="mh-hint">Taslak muhasebe programına aktarmak içindir; e-Fatura olarak gönderilmez.</p>
          </section>

          {data.payments.length > 0 && <section className="mh-card" aria-labelledby="mh-hareket">
            <h2 id="mh-hareket">Tahsilat hareketleri</h2>
            <table className="mh-table">
              <thead><tr><th>Tarih</th><th>Borçlu</th><th>Yöntem</th><th className="num">Tutar</th><th>Açıklama</th><th><span className="sr-only">İşlem</span></th></tr></thead>
              <tbody>{data.payments.map((row) => <Fragment key={row.id}>
                <tr className={row.voided || row.amount_cents < 0 ? "mh-void" : ""}>
                  <td data-label="Tarih">{formatDateTr(row.paid_on)}</td>
                  <td data-label="Borçlu"><span><strong>{row.debtor_name}</strong><small>{row.receivable_description}</small></span></td>
                  <td data-label="Yöntem">{METHODS[row.method] ?? row.method}</td>
                  <td data-label="Tutar" className="num">{money(row.amount_cents, row.currency)}</td>
                  <td data-label="Açıklama"><span>{row.note || "Açıklama yok"}<small>{row.actor_name}</small></span></td>
                  <td className="mh-act">{row.voided ? <span className="mh-badge bad">İptal edildi</span> : data.canEdit && row.amount_cents > 0 && <button type="button" className="mh-btn sec" onClick={() => toggle("void", row.id)}>İptal et</button>}</td>
                </tr>
                {open?.kind === "void" && open.id === row.id && <tr className="mh-form-row"><td colSpan={6}>
                  <form className="mh-form" onSubmit={(e) => { e.preventDefault(); void send({ action: "void", payment_id: row.id, reason: new FormData(e.currentTarget).get("reason") }, "Tahsilat iptal edildi; tutar alacağa geri eklendi."); }}>
                    <label className="wide">İptal gerekçesi<input name="reason" required minLength={5} maxLength={250} /></label>
                    <button className="mh-btn danger" disabled={busy}>Tahsilatı iptal et</button>
                    <button type="button" className="mh-btn sec" disabled={busy} onClick={() => setOpen(null)}>Vazgeç</button>
                  </form>
                </td></tr>}
              </Fragment>)}</tbody>
            </table>
          </section>}
        </>}
      </main>
    </CorporateShell>
  );
}
