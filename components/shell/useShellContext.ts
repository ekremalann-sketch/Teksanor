"use client";
import { useEffect, useState } from "react";
import type { NavContext } from "@/lib/navigation";
import { organizationFetch } from "@/lib/org-client";

export type ShellContext = {
  user: { fullName: string; username: string; platformAdmin: boolean };
  organization: { id: string; name: string; kind: string; viewAs: boolean };
  organizations: { id: string; name: string }[];
  access: Pick<NavContext, "profile" | "department" | "viewModules"> & { label: string };
  sector: string | null; canManage: boolean; home: string;
};
export const SHELL_CACHE_KEY = "teksanor_shell";

function cached(): ShellContext | null {
  try { return JSON.parse(sessionStorage.getItem(SHELL_CACHE_KEY) || "null") as ShellContext | null; } catch { return null; }
}

/**
 * Menü bilgisi. Ekranlar arasında geçerken menü boşalıp dolmasın diye son yanıt oturum boyunca tarayıcıda tutulur ve
 * her açılışta sunucudan yenilenir. Çıkışta silinir (lib/org-client signOut).
 */
export function useShellContext(revision?: string): ShellContext | null {
  const [context, setContext] = useState<ShellContext | null>(null);
  useEffect(() => {
    let alive = true;
    setContext((current) => current ?? cached());
    void organizationFetch("/api/shell").then(async (response) => {
      if (!alive || !response.ok) { if (alive && response.status === 401) { sessionStorage.removeItem(SHELL_CACHE_KEY); setContext(null); } return; }
      const next = (await response.json()) as ShellContext;
      if (!alive) return;
      setContext(next);
      try { sessionStorage.setItem(SHELL_CACHE_KEY, JSON.stringify(next)); } catch { /* depolama kapalıysa menü her açılışta yeniden alınır */ }
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [revision]);
  return context;
}
