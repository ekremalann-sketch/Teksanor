"use client";
import { useEffect } from "react";

/** İngilizce sayfalarda belge dili ve atlama bağlantısı İngilizce olur; sayfadan çıkınca Türkçeye döner. */
export function DocumentLanguage({ lang, skipLabel }: { lang: string; skipLabel: string }) {
  useEffect(() => {
    const root = document.documentElement, skip = document.querySelector<HTMLElement>(".workspace-skip");
    const before = { lang: root.lang, label: skip?.textContent ?? "" };
    root.lang = lang;
    if (skip) skip.textContent = skipLabel;
    return () => { root.lang = before.lang; if (skip) skip.textContent = before.label; };
  }, [lang, skipLabel]);
  return null;
}
