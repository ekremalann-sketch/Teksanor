"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Bell } from "lucide-react";
import { formatDateTimeTr } from "@/lib/format-tr";
import { notificationHref } from "@/lib/notification-links";
import { organizationFetch } from "@/lib/org-client";
import { useDismiss } from "./useDismiss";

type Notice = { id: string; title: string; body: string | null; entity_type: string | null; entity_id: string | null; created_at: string };

/** Bütün ekranlarda aynı bildirim zili. Liste açıkken okundu sayılmaz; kullanıcı kendisi işaretler. */
export function NotificationBell({ organizationId }: { organizationId: string }) {
  const [items, setItems] = useState<Notice[]>([]);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const load = useCallback(async () => {
    try {
      const response = await organizationFetch("/api/notifications", { headers: { "X-Teksanor-Background": "1" } }, organizationId);
      if (response.ok) { setItems(((await response.json()) as { notifications?: Notice[] }).notifications ?? []); setError(""); }
      else setError("Bildirimler alınamadı.");
    } catch { setError("Bağlantı yok; bildirimler yenilenemedi."); }
  }, [organizationId]);
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, 120_000);
    return () => window.clearInterval(timer);
  }, [load]);
  useDismiss(box, open, () => setOpen(false));
  async function readAll() {
    const response = await organizationFetch("/api/notifications", { method: "PATCH" }, organizationId).catch(() => null);
    if (response?.ok) setItems([]); else setError("Bildirimler okundu olarak işaretlenemedi.");
  }
  const label = items.length ? `Bildirimler, ${items.length} okunmamış` : "Bildirimler";
  return <div className="cs-pop" ref={box}>
    <button type="button" className="cs-icon-btn" aria-label={label} title={label} aria-expanded={open} onClick={() => { setOpen((value) => !value); if (!open) void load(); }}>
      <Bell size={19} aria-hidden="true" />{items.length > 0 && <em aria-hidden="true">{items.length > 99 ? "99+" : items.length}</em>}
    </button>
    {open && <div className="cs-popover" role="region" aria-label="Bildirimler">
      <div className="cs-popover-head"><b>Bildirimler</b>{items.length > 0 && <button type="button" onClick={() => void readAll()}>Tümünü okundu yap</button>}</div>
      {error && <p role="alert">{error}</p>}
      {!items.length && !error ? <p>Okunmamış bildiriminiz yok.</p> : <ul>{items.map((item) => <li key={item.id}><a href={notificationHref(item.entity_type, item.entity_id)}><b>{item.title}</b>{item.body && <span>{item.body}</span>}<small>{formatDateTimeTr(item.created_at)}</small></a></li>)}</ul>}
    </div>}
  </div>;
}
