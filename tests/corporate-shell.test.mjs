// Kurumsal uygulama kabuğu regresyon testleri: ortak kabuk kapsama alanı, tasarım belirteçleri ve odak/klavye davranışı.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");

test("corporate-shell.css ham hex renk kodu içermez, yalnız tasarım belirteçlerini kullanır", () => {
  const css = read("../app/corporate-shell.css");
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/, "corporate-shell.css içinde ham hex renk bulunmamalı");
  assert.match(css, /var\(--ui-brand\)/);
  assert.match(css, /var\(--ui-paper\)/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  assert.match(css, /@media print/);
});

test("CorporateShell tüm modül gruplarını, organizationId korumasını ve Escape kapanışını içerir", () => {
  // Menü tek kaynaktan gelir (lib/navigation.ts); kabuk onu çizer ve kendi listesini tutmaz.
  const shell = read("../components/CorporateShell.tsx");
  assert.match(shell, /navigationFor\(/);
  assert.doesNotMatch(shell, /href: "\/servis"/);
  const src = shell + read("../lib/navigation.ts");
  for (const label of ["Ana Çalışma Alanı", "Servis Alt Modülleri", "Yönetim & Uyum"]) {
    assert.ok(src.includes(label), `Eksik menü grubu: ${label}`);
  }
  for (const href of [
    "/panel",
    "/servis",
    "/hakedis",
    "/birimler",
    "/servis/plan",
    "/servis/stok",
    "/servis/kasa",
    "/servis/sablonlar",
    "/servis/akis",
    "/kullanicilar",
    "/veri-yonetimi",
    "/hesap-guvenligi",
  ]) {
    assert.ok(src.includes(`"${href}"`), `Eksik modül bağlantısı: ${href}`);
  }
  assert.match(src, /signOut\("\/giris"\)/);
  assert.match(src, /Çıkış Yap/);
  assert.match(src, /organizationId/);
  assert.match(src, /Escape/);
});

test("Tüm iç çalışma alanı sayfaları CorporateShell kabuğu ile sarılıdır", () => {
  const targets = [
    "../components/HakedisWorkspace.tsx",
    "../app/servis/page.tsx",
    "../app/servis/plan/page.tsx",
    "../app/servis/stok/page.tsx",
    "../app/servis/kasa/page.tsx",
    "../app/servis/sablonlar/page.tsx",
    "../app/servis/akis/page.tsx",
    "../app/birimler/page.tsx",
    "../app/kullanicilar/page.tsx",
    "../app/veri-yonetimi/client.tsx",
    "../app/muhasebe/muhasebe-client.tsx",
    "../app/hesap-guvenligi/page.tsx",
    "../components/Dashboard.tsx",
  ];
  for (const file of targets) {
    const src = read(file);
    assert.match(src, /<CorporateShell\b/, `${file} CorporateShell kullanmalı`);
  }
});
