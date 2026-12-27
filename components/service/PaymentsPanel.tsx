"use client";

import { useEffect, useState, type FormEvent } from "react";
import { errorText, formatDateTimeTr } from "@/lib/format-tr";
import { centsToInput, moneyToCents } from "@/lib/money-input";

type Payment = { id: string; kind: string; amount_cents: number; method: string; reason: string; created_at: string; actor: string; voided: number };
type Data = { manage: boolean; payments: Payment[]; paidCents: number; quoteCents: number; legacyCents: number };
type Props = { manage: boolean; jobId: string; organizationId: string; version: number; stage: string; onChanged: () => Promise<void> };
const kinds: Record<string, string> = { payment: "Tahsilat", refund: "İade", void: "Tahsilat iptali" };
const methods: Record<string, string> = { nakit: "Nakit", havale: "Havale/EFT", kart: "Kart", diger: "Diğer" };
const money = (cents: number) => (cents / 100).toLocaleString("tr-TR", { style: "currency", currency: "TRY" });
const OPEN = ["quote_approved", "in_progress", "completed", "accepted"];

export function PaymentsPanel({ manage, jobId, organizationId, version, stage, onChanged }: Props) {
 const [data, setData] = useState<Data | null>(null);
 const [refresh, setRefresh] = useState(0);
 const [busy, setBusy] = useState(false);
 const [message, setMessage] = useState("");
 const open = OPEN.includes(stage);
 useEffect(() => {
  const controller = new AbortController();
  fetch("/api/service/payments?jobId=" + encodeURIComponent(jobId), {
   headers: { "X-Organization-Id": organizationId }, cache: "no-store", signal: controller.signal,
  }).then(async response => {
   const result = await response.json();
   if (!response.ok) throw new Error(result.error || "Tahsilatlar alınamadı.");
   if (!controller.signal.aborted) setData(result);
  }).catch(error => { if (!controller.signal.aborted) setMessage(errorText(error, "Tahsilatlar alınamadı.")); });
  return () => controller.abort();
 }, [jobId, organizationId, version, refresh]);

 async function submit(event: FormEvent<HTMLFormElement>, action: string, paymentId?: string) {
  event.preventDefault();
  if (busy) return;
  const form = event.currentTarget, fields = Object.fromEntries(new FormData(form)) as Record<string, string>;
  const cents = fields.amount === undefined ? undefined : moneyToCents(fields.amount);
  if (cents === null || cents === 0) { setMessage("Tutarı 1.500 veya 1.500,50 biçiminde yazın."); return; }
  setBusy(true);
  setMessage("");
  try {
   const response = await fetch("/api/service/payments", {
    method: "POST", headers: { "Content-Type": "application/json", "X-Organization-Id": organizationId },
    body: JSON.stringify({
     action, jobId, version, paymentId, requestId: crypto.randomUUID(), method: fields.method, reason: fields.reason,
     amountCents: cents,
    }),
   });
   const result = await response.json();
   if (!response.ok) throw new Error(result.error || "Tahsilat kaydedilemedi.");
   setRefresh(value => value + 1);
   setMessage(action === "payment-add" ? "Tahsilat kaydedildi." : action === "payment-void" ? "Tahsilat kaydı iptal edildi." : "İade kaydedildi.");
   form.reset();
   await onChanged();
  } catch (error) {
   setMessage(errorText(error, "Tahsilat kaydedilemedi."));
  } finally { setBusy(false); }
 }
 const remaining = data ? Math.max(0, data.quoteCents - data.paidCents) : 0;
 const methodSelect = <label>Yöntem <select name="method" required defaultValue="havale">
  {Object.entries(methods).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
 </select></label>;

 return <details className="service-card">
  <summary>Tahsilat hareketleri {data ? `· Tahsil edilen ${money(data.paidCents)} · Kalan ${money(remaining)}` : ""}</summary>
  {data && data.legacyCents !== 0 && <p>Hareket kaydı tutulmadan önce girilmiş tahsilat: {money(data.legacyCents)}</p>}
  {data?.payments.length === 0 && <p>Bu iş için henüz tahsilat hareketi yok.</p>}
  <ul>{data?.payments.map(row => <li key={row.id}>
   {formatDateTimeTr(row.created_at)} · {kinds[row.kind] ?? row.kind} · {money(row.amount_cents)} · {methods[row.method] ?? row.method}
   {row.reason && <> · {row.reason}</>} · {row.actor}{row.voided ? " · iptal edildi" : ""}
   {manage && open && row.kind === "payment" && !row.voided && <details>
    <summary>Bu kaydı iptal et</summary>
    <form className="service-grid" onSubmit={event => void submit(event, "payment-void", row.id)}>
     <label>İptal gerekçesi <input name="reason" required maxLength={500} /></label>
     <button disabled={busy}>Tahsilat kaydını iptal et</button>
    </form>
   </details>}
  </li>)}</ul>
  {open && data && <>
   {remaining > 0 && <form className="service-grid" onSubmit={event => void submit(event, "payment-add")}>
    <label>Tahsil edilen tutar (TL) <input key={remaining} name="amount" inputMode="decimal" defaultValue={centsToInput(remaining)} required /></label>
    {methodSelect}
    <button disabled={busy}>Tahsilat ekle</button>
   </form>}
   {manage && data.paidCents > 0 && <details>
    <summary>Müşteriye iade</summary>
    <form className="service-grid" onSubmit={event => void submit(event, "payment-refund")}>
     <label>İade tutarı (TL) <input name="amount" inputMode="decimal" required /></label>
     {methodSelect}
     <label>İade gerekçesi <input name="reason" required maxLength={500} /></label>
     <button disabled={busy}>İadeyi kaydet</button>
    </form>
   </details>}
  </>}
  <p role="status">{message || (data ? "" : "Tahsilatlar yükleniyor…")}</p>
 </details>;
}
