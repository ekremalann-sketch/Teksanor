"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

type Receivable = {
  id: string;
  source_type: string;
  source_id: string;
  debtor_name: string;
  description: string;
  currency: string;
  amount_cents: number;
  paid_cents: number;
  remaining_cents: number;
  due_date: string | null;
  status: string;
  overdue: boolean;
};

type Payment = {
  id: string;
  debtor_name: string;
  receivable_description: string;
  currency: string;
  amount_cents: number;
  method: string;
  paid_on: string;
  note: string;
};

type ServiceInvoice = {
  id: string;
  order_number: string;
  title: string;
  customer_name: string;
  stage: string;
  quote_cents: number;
  paid_cents: number;
};

type Snapshot = {
  receivables: Receivable[];
  payments: Payment[];
  serviceInvoices: ServiceInvoice[];
  summary: { total_cents: number; paid_cents: number; remaining_cents: number; open_count: number; overdue_count: number; today: string };
};

const fmt = (cents: number, currency = "TRY") =>
  new Intl.NumberFormat("tr-TR", { style: "currency", currency, minimumFractionDigits: 2 }).format((cents || 0) / 100);

export default function MuhasebeClient() {
  const [data, setData] = useState<Snapshot | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [amountTl, setAmountTl] = useState("");
  const [method, setMethod] = useState("havale");
  const [paidOn, setPaidOn] = useState(() => new Date().toLocaleDateString("en-CA", { timeZone: "Europe/Istanbul" }));
  const [note, setNote] = useState("");

  const load = useCallback(async () => {
    setError("");
    const res = await fetch("/api/receivables", { cache: "no-store" });
    const body = (await res.json()) as Snapshot & { error?: string };
    if (!res.ok) {
      setError(body.error || "Muhasebe verileri alınamadı.");
      return;
    }
    setData(body);
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function recordPayment(rec: Receivable) {
    const parsed = Math.round(Number(amountTl.replace(",", ".")) * 100);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setError("Geçerli bir tahsilat tutarı girin.");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/receivables", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          receivable_id: rec.id,
          amount_cents: parsed,
          method,
          paid_on: paidOn,
          note,
          request_id: `pay-${rec.id}-${Date.now()}`,
        }),
      });
      const body = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) {
        setError(body.error || "Tahsilat kaydedilemedi.");
      } else {
        setNotice("Tahsilat kaydedildi.");
        setActiveId(null);
        setAmountTl("");
        setNote("");
        await load();
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <main id="main-content" className="mh-wrap">
      <style>{`
        .mh-wrap{max-width:1200px;margin:0 auto;padding:24px 16px;font-family:system-ui,-apple-system,sans-serif;color:#12243a}
        .mh-top{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;margin-bottom:20px;padding-bottom:14px;border-bottom:1px solid #d7e2ec}
        .mh-nav{display:flex;flex-wrap:wrap;gap:8px}
        .mh-nav a{display:inline-flex;align-items:center;min-height:44px;padding:0 14px;border-radius:10px;border:1px solid #c5d4e2;background:#fff;color:#12243a;text-decoration:none;font-weight:600;font-size:14px}
        .mh-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin-bottom:20px}
        .mh-kpi{background:#fff;border:1px solid #d7e2ec;border-radius:12px;padding:14px;display:grid;gap:4px}
        .mh-kpi small{color:#4b627a;font-size:12px;font-weight:700;text-transform:uppercase}
        .mh-kpi b{font-size:22px;color:#0f2b46}
        .mh-card{background:#fff;border:1px solid #d7e2ec;border-radius:14px;padding:16px;margin-bottom:18px}
        .mh-scroll{overflow-x:auto}
        .mh-table{width:100%;border-collapse:collapse;font-size:14px}
        .mh-table th,.mh-table td{padding:10px 8px;border-bottom:1px solid #e4ecf2;text-align:left;vertical-align:top}
        .mh-btn{min-height:44px;padding:0 14px;border-radius:10px;border:1px solid #0f4c81;background:#0f4c81;color:#fff;font-weight:700;cursor:pointer}
        .mh-btn.sec{background:#fff;color:#12243a;border-color:#c5d4e2}
        .mh-btn:disabled{opacity:.5;cursor:default}
        .mh-form{display:flex;flex-wrap:wrap;gap:8px;align-items:end;margin-top:8px;padding:10px;background:#f5f8fb;border-radius:10px}
        .mh-form label{display:grid;gap:4px;font-size:12px;font-weight:600}
        .mh-form input,.mh-form select{min-height:44px;padding:0 10px;border:1px solid #c5d4e2;border-radius:8px;background:#fff;color:#12243a}
        .mh-badge{display:inline-block;padding:3px 9px;border-radius:999px;font-size:12px;font-weight:700}
        .mh-badge.ok{background:#e3f5ec;color:#0c6844}
        .mh-badge.warn{background:#fff2d6;color:#7c4700}
        .mh-badge.bad{background:#fde8e8;color:#9b1c1c}
        .mh-err{padding:12px;border-radius:10px;background:#fde8e8;color:#9b1c1c;font-weight:600;margin-bottom:12px}
        .mh-ok{padding:12px;border-radius:10px;background:#e3f5ec;color:#0c6844;font-weight:600;margin-bottom:12px}
      `}</style>

      <header className="mh-top">
        <div>
          <h1 style={{ margin: 0, fontSize: "1.5rem" }}>Muhasebe ve Alacak Takibi</h1>
          <p style={{ margin: "4px 0 0", color: "#4b627a", fontSize: "0.9rem" }}>
            Onaylanan hak ediş alacakları, tahsilat kayıtları ve servis fatura taslakları
          </p>
        </div>
        <nav className="mh-nav" aria-label="Muhasebe geçişleri">
          <Link href="/panel">Genel Bakış</Link>
          <Link href="/hakedis">Hak Ediş</Link>
          <Link href="/kasa">Gün Sonu Kasa</Link>
          <Link href="/servis">İşlem Masası</Link>
        </nav>
      </header>

      {error && <div role="alert" className="mh-err">{error}</div>}
      {notice && <div role="status" className="mh-ok">{notice}</div>}

      {data && (
        <>
          <section className="mh-kpis" aria-label="Alacak özeti">
            <div className="mh-kpi"><small>Toplam Alacak</small><b>{fmt(data.summary.total_cents)}</b></div>
            <div className="mh-kpi"><small>Tahsil Edilen</small><b>{fmt(data.summary.paid_cents)}</b></div>
            <div className="mh-kpi"><small>Kalan Alacak</small><b>{fmt(data.summary.remaining_cents)}</b></div>
            <div className="mh-kpi"><small>Açık / Vadesi Geçen</small><b>{data.summary.open_count} / {data.summary.overdue_count}</b></div>
          </section>

          <section className="mh-card">
            <h2 style={{ marginTop: 0 }}>Hak Ediş ve Teminat Alacakları</h2>
            {data.receivables.length === 0 ? (
              <p style={{ color: "#4b627a" }}>Henüz onaylanmış hak ediş alacağı bulunmuyor.</p>
            ) : (
              <div className="mh-scroll">
                <table className="mh-table">
                  <thead>
                    <tr>
                      <th>Borçlu / Açıklama</th>
                      <th>Vade</th>
                      <th>Tutar</th>
                      <th>Tahsil</th>
                      <th>Kalan</th>
                      <th>Durum</th>
                      <th>İşlem</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.receivables.map((r) => (
                      <tr key={r.id}>
                        <td>
                          <strong>{r.debtor_name}</strong>
                          <div style={{ color: "#4b627a", fontSize: "12px" }}>{r.description}</div>
                        </td>
                        <td>{r.due_date || "—"}</td>
                        <td>{fmt(r.amount_cents, r.currency)}</td>
                        <td>{fmt(r.paid_cents, r.currency)}</td>
                        <td><strong>{fmt(r.remaining_cents, r.currency)}</strong></td>
                        <td>
                          <span className={`mh-badge ${r.status === "odendi" ? "ok" : r.overdue ? "bad" : "warn"}`}>
                            {r.status === "odendi" ? "Ödendi" : r.overdue ? "Vadesi geçti" : r.status === "kismi" ? "Kısmi" : "Açık"}
                          </span>
                        </td>
                        <td>
                          {r.remaining_cents > 0 && (
                            activeId === r.id ? (
                              <div className="mh-form">
                                <label>
                                  Tutar (TL)
                                  <input type="text" value={amountTl} onChange={(e) => setAmountTl(e.target.value)} placeholder={(r.remaining_cents / 100).toFixed(2)} />
                                </label>
                                <label>
                                  Yöntem
                                  <select value={method} onChange={(e) => setMethod(e.target.value)}>
                                    <option value="havale">Havale</option>
                                    <option value="eft">EFT</option>
                                    <option value="nakit">Nakit</option>
                                    <option value="kart">Kart</option>
                                    <option value="cek">Çek</option>
                                  </select>
                                </label>
                                <label>
                                  Tarih
                                  <input type="date" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
                                </label>
                                <label>
                                  Not
                                  <input type="text" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Dekont / açıklama" />
                                </label>
                                <button type="button" className="mh-btn" disabled={busy} onClick={() => void recordPayment(r)}>Kaydet</button>
                                <button type="button" className="mh-btn sec" disabled={busy} onClick={() => setActiveId(null)}>Vazgeç</button>
                              </div>
                            ) : (
                              <button type="button" className="mh-btn" onClick={() => { setActiveId(r.id); setAmountTl((r.remaining_cents / 100).toFixed(2)); }}>
                                Tahsilat kaydet
                              </button>
                            )
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="mh-card">
            <h2 style={{ marginTop: 0 }}>Onaylı Servis İşleri ve Fatura Taslakları</h2>
            {data.serviceInvoices.length === 0 ? (
              <p style={{ color: "#4b627a" }}>Fatura taslağına hazır onaylı servis işi bulunmuyor.</p>
            ) : (
              <div className="mh-scroll">
                <table className="mh-table">
                  <thead>
                    <tr>
                      <th>İş No</th>
                      <th>Müşteri / İş</th>
                      <th>Tutar</th>
                      <th>Tahsil</th>
                      <th>Taslak</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.serviceInvoices.map((j) => (
                      <tr key={j.id}>
                        <td>{j.order_number}</td>
                        <td><strong>{j.customer_name}</strong> · {j.title}</td>
                        <td>{fmt(j.quote_cents)}</td>
                        <td>{fmt(j.paid_cents)}</td>
                        <td>
                          <a className="mh-btn sec" style={{ display: "inline-flex", alignItems: "center", textDecoration: "none" }} href={`/api/service/invoice?id=${encodeURIComponent(j.id)}`}>
                            XML Taslak İndir
                          </a>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {data.payments.length > 0 && (
            <section className="mh-card">
              <h2 style={{ marginTop: 0 }}>Son Tahsilat Hareketleri</h2>
              <div className="mh-scroll">
                <table className="mh-table">
                  <thead>
                    <tr><th>Tarih</th><th>Borçlu</th><th>Yöntem</th><th>Tutar</th><th>Not</th></tr>
                  </thead>
                  <tbody>
                    {data.payments.map((p) => (
                      <tr key={p.id}>
                        <td>{p.paid_on}</td>
                        <td>{p.debtor_name}</td>
                        <td>{p.method}</td>
                        <td>{fmt(p.amount_cents, p.currency)}</td>
                        <td>{p.note || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}
    </main>
  );
}
