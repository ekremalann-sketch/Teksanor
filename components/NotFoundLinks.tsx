"use client";
import { useEffect, useState } from "react";
import { ArrowLeft } from "lucide-react";

/** Oturumu açık kişi uygulamadan çıkarılmaz: kendi ilk ekranına ve önceki sayfaya döner. */
export function NotFoundLinks() {
  const [home, setHome] = useState<string | null>(null), [back, setBack] = useState(false);
  useEffect(() => {
    setBack(history.length > 1);
    let organization = "";
    try { organization = localStorage.getItem("teksanor_organization") || ""; } catch { /* depolama kapalı */ }
    fetch(`/api/auth/session${organization ? `?organizationId=${encodeURIComponent(organization)}` : ""}`, { cache: "no-store" })
      .then((response) => response.json()).then((session: { authenticated?: boolean; homePath?: string }) => { if (session.authenticated) setHome(session.homePath || "/panel"); }).catch(() => undefined);
  }, []);
  return <><p>{home ? "Oturumunuz açık. Çalışma alanınıza dönebilirsiniz." : "Bağlantıyı kontrol edin veya ana sayfaya dönün."}</p><div><a href={home ?? "/"}><ArrowLeft size={17} aria-hidden="true" /> {home ? "Çalışma alanına dön" : "Ana sayfaya dön"}</a>{back && <button type="button" onClick={() => history.back()}>Önceki sayfa</button>}</div></>;
}
