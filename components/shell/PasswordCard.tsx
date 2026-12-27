"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { errorText } from "@/lib/format-tr";

/** Hesap güvenliği ekranındaki parola değiştirme bölümü; her rol kendi parolasını buradan yeniler. */
export function PasswordCard() {
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [done, setDone] = useState(false);
  const card = useRef<HTMLElement>(null);
  useEffect(() => { if (location.hash === "#parola") card.current?.scrollIntoView({ block: "center" }); }, []);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget, fields = Object.fromEntries(new FormData(form)) as Record<string, string>;
    setError(""); setDone(false);
    if (fields.newPassword !== fields.confirmPassword) { setError("Yeni parolalar birbiriyle aynı değil."); return; }
    setBusy(true);
    try {
      const response = await fetch("/api/auth/password", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ currentPassword: fields.currentPassword, newPassword: fields.newPassword }) });
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(body.error || "Parola değiştirilemedi.");
      form.reset(); setDone(true);
    } catch (reason) { setError(errorText(reason, "Parola değiştirilemedi.")); } finally { setBusy(false); }
  }
  return <section className="account-security-card" id="parola" ref={card} aria-labelledby="parola-baslik">
    <h2 id="parola-baslik">Parolayı değiştir</h2>
    <form onSubmit={(event) => void submit(event)} className="password-form">
      <label className="security-field"><span>Mevcut parola</span><input name="currentPassword" type="password" autoComplete="current-password" required /></label>
      <label className="security-field"><span>Yeni parola</span><input name="newPassword" type="password" minLength={10} maxLength={128} autoComplete="new-password" required aria-describedby="parola-kural" /><small id="parola-kural">En az 10 karakter.</small></label>
      <label className="security-field"><span>Yeni parola tekrar</span><input name="confirmPassword" type="password" minLength={10} maxLength={128} autoComplete="new-password" required /></label>
      {error && <p className="form-error" role="alert">{error}</p>}
      {done && <p className="security-success" role="status">Parolanız değişti. Diğer cihazlardaki oturumlarınız kapatıldı.</p>}
      <button className="panel-primary" disabled={busy}>{busy ? "Değiştiriliyor…" : "Parolayı değiştir"}</button>
    </form>
  </section>;
}
