"use client";
import { useEffect, type RefObject } from "react";

/** Açılır kutuyu dışına dokununca veya Escape ile kapatır. */
export function useDismiss(ref: RefObject<HTMLElement | null>, open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const pointer = (event: PointerEvent) => { if (!ref.current?.contains(event.target as Node)) close(); };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    document.addEventListener("pointerdown", pointer, true);
    window.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", pointer, true); window.removeEventListener("keydown", key); };
  }, [open, close, ref]);
}
