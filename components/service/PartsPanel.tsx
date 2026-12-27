"use client";

import { useEffect, useState, type FormEvent } from "react";
import { errorText, formatDateTimeTr } from "@/lib/format-tr";
import { isWholeUnit } from "@/lib/service-parts";

type Line = { unit: string; part_id: string; code: string; name: string; reserved: number; used: number; unit_cost_cents?: number };
type Movement = { kind: string; quantity: number; created_at: string; unit: string; code: string; name: string; actor: string };
type Stock = { unit: string; id: string; code: string; name: string; on_hand: number };
type Props = {
 jobId: string; organizationId: string; version: number; stage: string; manage: boolean; canWrite: boolean;
 onChanged: () => Promise<void>;
};
const kinds: Record<string, string> = { receive: "Depo girişi", reserve: "İşe ayrıldı", consume: "Kullanıldı", return: "Depoya iade" };
const money = (cents: number) => (cents / 100).toLocaleString("tr-TR", { style: "currency", currency: "TRY" });
const qty = (value: number, unit: string) => `${value.toLocaleString("tr-TR", { maximumFractionDigits: 3 })} ${unit}`;
const step = (unit?: string) => (unit && !isWholeUnit(unit) ? { min: "0.001", step: "0.001" } : { min: "1", step: "1" });
const requestId = () => crypto.randomUUID();

export function PartsPanel({ jobId, organizationId, version, stage, manage, canWrite, onChanged }: Props) {
 const [data, setData] = useState<{ lines: Line[]; movements: Movement[]; stock: Stock[]; mayReserve: boolean } | null>(null);
 const [refresh, setRefresh] = useState(0);
 const [busy, setBusy] = useState(false);
 const [message, setMessage] = useState("");
 const [picked, setPicked] = useState("");
 const mayReserve = Boolean(data?.mayReserve) && ["requested", "quoted", "quote_approved", "in_progress"].includes(stage);
 const mayConsume = canWrite && ["quote_approved", "in_progress"].includes(stage);
 useEffect(() => {
  const controller = new AbortController();
  fetch("/api/service/parts?jobId=" + encodeURIComponent(jobId), {
   headers: { "X-Organization-Id": organizationId }, cache: "no-store", signal: controller.signal,
  }).then(async response => {
   const result = await response.json();
   if (!response.ok) throw new Error(result.error || "Parçalar alınamadı.");
   if (!controller.signal.aborted) setData(result);
  }).catch(error => { if (!controller.signal.aborted) setMessage(errorText(error, "Parçalar alınamadı.")); });
  return () => controller.abort();
 }, [jobId, organizationId, version, refresh]);

 async function send(body: Record<string, unknown>, form?: HTMLFormElement) {
  if (busy) return;
  setBusy(true);
  setMessage("");
  try {
   const response = await fetch("/api/service/parts", {
    method: "POST", headers: { "Content-Type": "application/json", "X-Organization-Id": organizationId },
    body: JSON.stringify({ ...body, jobId, requestId: requestId() }),
   });
   const result = await response.json();
   if (!response.ok) throw new Error(result.error || "Parça işlemi kaydedilemedi.");
   setRefresh(value => value + 1);
   setMessage("Parça hareketi kaydedildi.");
   // Önceki miktar ikinci parçaya taşınmasın.
   form?.reset(); setPicked("");
   await onChanged();
  } catch (error) {
   setMessage(errorText(error, "Parça işlemi kaydedilemedi."));
  } finally { setBusy(false); }
 }
 function submit(event: FormEvent<HTMLFormElement>, action: string, partId?: string) {
  event.preventDefault();
  const fields = Object.fromEntries(new FormData(event.currentTarget));
  void send({ action, partId: partId ?? fields.partId, quantity: Number(fields.quantity) }, event.currentTarget);
 }
 // Farklı birimler (kg, adet) toplanmaz; kaç parça çeşidinin ayrıldığı yazılır.
 const reserved = data?.lines.filter((line) => line.reserved > 0).length ?? 0;
 const chosen = data?.stock.find((item) => item.id === picked);

 return <details className="service-card">
  <summary>Parçalar {data ? `(${data.lines.length})` : ""}{reserved > 0 ? ` · ${reserved} parça ayrılmış` : ""}</summary>
  {data?.lines.length === 0 && <p>Bu işe henüz parça ayrılmadı.</p>}
  {data?.lines.map(line => <article key={line.part_id}>
   <h4>{line.code} · {line.name}</h4>
   <p>Ayrılan: {qty(line.reserved, line.unit)} · Kullanılan: {qty(line.used, line.unit)}{line.unit_cost_cents !== undefined && <> · Kullanım maliyeti: {money(line.used * line.unit_cost_cents)}</>}</p>
   {line.reserved > 0 && canWrite && <div className="service-actions">
    {mayConsume && <form onSubmit={event => submit(event, "part-consume", line.part_id)}>
     <label>Kullanılan ({line.unit}) <input key={line.reserved} name="quantity" type="number" {...step(line.unit)} max={line.reserved} required defaultValue={line.reserved} /></label>
     <button disabled={busy}>Kullanıldı olarak kaydet</button>
    </form>}
    <form onSubmit={event => submit(event, "part-return", line.part_id)}>
     <label>İade ({line.unit}) <input key={line.reserved} name="quantity" type="number" {...step(line.unit)} max={line.reserved} required defaultValue={line.reserved} /></label>
     <button disabled={busy}>Depoya iade et</button>
    </form>
   </div>}
  </article>)}
  {reserved > 0 && <small>İş kapatılmadan önce ayrılan parçalar kullanıldı veya iade edildi olarak işaretlenmelidir.</small>}
  {mayReserve && data && (data.stock.length
   ? <form className="service-grid" onSubmit={event => submit(event, "part-reserve")}>
    <label>Depodan parça <select name="partId" required value={picked} onChange={(event) => setPicked(event.target.value)}>
     <option value="" disabled>Parça seçin</option>
     {data.stock.map(item => <option key={item.id} value={item.id} disabled={item.on_hand <= 0}>{item.code} · {item.name} (depoda {qty(item.on_hand, item.unit)})</option>)}
    </select></label>
    <label>Miktar{chosen ? ` (${chosen.unit})` : ""} <input key={picked} name="quantity" type="number" {...step(chosen?.unit)} max={chosen?.on_hand} required defaultValue={chosen && !isWholeUnit(chosen.unit) ? "" : 1} /></label>
    <button disabled={busy}>İşe ayır</button>
   </form>
   : <p>Depoda tanımlı parça yok. Parça tanımı ve depo girişi Stok ekranından yapılır.</p>)}
  {manage && <p><a href="/servis/stok">Parça tanımı ve depo girişi: Stok ekranı</a></p>}
  {manage && data && data.movements.length > 0 && <details>
   <summary>Hareket geçmişi</summary>
   <ul>{data.movements.map((row, index) => <li key={index}>{formatDateTimeTr(row.created_at)} · {kinds[row.kind] ?? row.kind} · {row.code} · {qty(row.quantity, row.unit)} · {row.actor}</li>)}</ul>
  </details>}
  <p role="status">{message || (data ? "" : "Parçalar yükleniyor…")}</p>
 </details>;
}
