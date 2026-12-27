"use client";
import { useState } from "react";
import { errorText } from "@/lib/format-tr";
import { organizationFetch } from "@/lib/org-client";

const SECTORS = ["Teknik servis", "Bakım ve onarım", "Mühendislik ve taahhüt"];

/** Yeni firmaya bir kez sorulur: menü, seçilen işe göre sadeleşir. Yanıt Firma bilgilerinden değiştirilebilir. */
export function SectorQuestion({ organizationId }: { organizationId: string }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [other, setOther] = useState("");
  async function save(sector: string) {
    setBusy(true); setError("");
    try {
      const response = await organizationFetch("/api/organization", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sector }) }, organizationId);
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(body.error || "Kaydedilemedi.");
      window.location.reload();
    } catch (e) { setError(errorText(e, "Kaydedilemedi.")); setBusy(false); }
  }
  return <section className="sector-question" aria-labelledby="sektor-soru">
    <h2 id="sektor-soru">Firmanız ne iş yapıyor?</h2>
    <p>Menüyü yalnız kullanacağınız ekranlarla sadeleştirelim. Sonradan Firma bilgilerinden değiştirebilirsiniz.</p>
    <div>{SECTORS.map((sector) => <button key={sector} type="button" disabled={busy} onClick={() => void save(sector)}>{sector}</button>)}</div>
    <form onSubmit={(event) => { event.preventDefault(); void save(other.trim()); }}><label>Başka bir iş<input value={other} onChange={(event) => setOther(event.target.value)} minLength={2} maxLength={80} required /></label><button disabled={busy || other.trim().length < 2}>Kaydet</button></form>
    {error && <p role="alert">{error}</p>}
  </section>;
}
