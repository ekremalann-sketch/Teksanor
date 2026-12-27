// Derlenmiş uygulamada tarayıcı kontrolü: hak ediş PDF'i dolu mu, yüklenen fotoğraf panelde listeleniyor mu?
// Yalnız yerel sunucuda, sentetik veriyle çalışır. Playwright proje bağımlılığı değildir; yolu ortamdan verilir.
//   npm run build:pages
//   npx wrangler pages dev dist/pages --port 8799 --d1 DB=yerel --r2 UPLOADS --persist-to <geçici klasör> \
//     --binding ADMIN1_PASSWORD=<rastgele> --binding ADMIN2_PASSWORD=<rastgele>   (ilk açılışta zorunlu)
//   drizzle/*.sql ve db/migrations/*.sql dosyaları yerel veri tabanına bir kez uygulanır.
//   PLAYWRIGHT_MODULE=<playwright yolu> CHECK_OUTPUT=<klasör> node scripts/browser-check.mjs
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";

const base = process.env.CHECK_URL || "http://localhost:8799";
assert.match(new URL(base).hostname, /^(localhost|127\.0\.0\.1)$/, "Kontrol yalnız yerel sunucuda çalışır.");
const playwright = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : "playwright");
const chromium = playwright.chromium ?? playwright.default.chromium;
const output = process.env.CHECK_OUTPUT || "tests/.tmp/browser";
await mkdir(output, { recursive: true });

const tag = randomBytes(4).toString("hex"), password = randomBytes(18).toString("base64url");
const browser = await chromium.launch();
const session = async (options = {}) => { const context = await browser.newContext({ baseURL: base, viewport: { width: 1280, height: 900 }, ...options }); return { context, page: await context.newPage() }; };
const call = async (context, path, method, data) => { const r = await context.request.fetch(path, { method, data, headers: { Origin: base } }); const body = await r.json().catch(() => ({})); return { status: r.status(), ...body }; };
const login = async (username, options) => { const s = await session(options); const r = await call(s.context, "/api/auth/login", "POST", { username, password }); assert.equal(r.status, 200, `giriş: ${r.error}`); return s; };
const shot = (page, name, fullPage = false) => page.screenshot({ path: join(output, `${name}.png`), fullPage });
const JPEG = Buffer.from("/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAAGAAgDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAABv/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJAAnHX/2Q==", "base64");

try {
  const owner = await session();
  const created = await call(owner.context, "/api/auth/register", "POST", { noticeVersion: "2026-10-10", companyName: "Ege Tesisat Ltd.", username: `sahip-${tag}`, email: `sahip-${tag}@ornek.test`, fullName: "Firma Sahibi", password });
  assert.ok([200, 201].includes(created.status), created.error);
  for (const [username, fullName, accessProfile] of [["finans", "Finans Uzmanı", "finance"], ["teknik", "Saha Teknisyeni", "employee"]]) assert.equal((await call(owner.context, "/api/users", "POST", { username: `${username}-${tag}`, fullName, accessProfile, password })).status, 201);
  const members = (await call(owner.context, "/api/service/jobs", "GET")).members;

  // 1) Hak ediş: finans hazırlar, sahip aşımı görüp onaylar, PDF dolu çıkar.
  const finance = await login(`finans-${tag}`);
  const contract = await call(finance.context, "/api/hakedis", "POST", { action: "create_contract", contractNo: "S-2026-01", title: "VRF tesisatı", employerName: "Liman Yapı A.Ş.", contractAmountCents: 1_000_000, boqItems: [{ pozNo: "15.100", description: "Kanal montajı", unit: "m2", contractQtyMilli: 100_000, unitPriceCents: 10_000 }] });
  const measurements = [{ boqItemId: contract.boqItemIds[0], currentQtyMilli: 60_000 }];
  const one = await call(finance.context, "/api/hakedis", "POST", { action: "create_report", contractId: contract.id, periodStart: "2026-10-01", periodEnd: "2026-10-31", measurements });
  const two = await call(finance.context, "/api/hakedis", "POST", { action: "create_report", contractId: contract.id, periodStart: "2026-11-01", periodEnd: "2026-11-30", measurements });
  assert.equal((await call(finance.context, `/api/hakedis/${one.id}`, "PATCH", { action: "submit" })).status, 200);
  const race = await Promise.all([1, 2, 3].map(() => call(owner.context, `/api/hakedis/${one.id}`, "PATCH", { action: "approve" })));
  assert.equal(race.filter((r) => r.status === 200).length, 1, "eşzamanlı üç onaydan yalnız biri geçer");
  assert.equal((await call(finance.context, `/api/hakedis/${two.id}`, "PATCH", { action: "submit" })).code, "CONTRACT_QTY_OVERRUN");
  assert.equal((await call(finance.context, `/api/hakedis/${two.id}`, "PATCH", { action: "submit", overrunApproved: true, overrunReason: "İşveren revize proje onayı verdi" })).status, 200);
  await owner.page.goto(`/hakedis?report=${two.id}`);
  const approve = owner.page.getByRole("button", { name: "Onayla ve Kilitle" });
  await approve.waitFor(); assert.ok(await approve.isDisabled(), "aşım onayı verilmeden onay düğmesi kapalı");
  await shot(owner.page, "hakedis-asim-onayi", true);
  await owner.page.getByLabel(/aşımı onaylıyorum/).check(); await approve.click();
  await owner.page.locator(".hk-sod-bar .hk-badge.onaylandi").waitFor();
  const table = await owner.page.locator(".hk-table-wrap").last().evaluate((e) => ({ seen: e.clientWidth, content: e.scrollWidth }));
  assert.ok(table.content <= table.seen + 1, `metraj tablosu 1280 px'te kesiliyor: ${JSON.stringify(table)}`);
  const pdf = await owner.page.pdf({ preferCSSPageSize: true, printBackground: true });
  await writeFile(join(output, "hakedis.pdf"), pdf);
  assert.ok(pdf.length > 15_000, `hak ediş PDF'i boş görünüyor (${pdf.length} bayt)`);
  await owner.page.emulateMedia({ media: "print" });
  assert.ok(await owner.page.locator(".hk-print-sheet").isVisible()); assert.equal(await owner.page.locator(".cs-sidebar").isVisible(), false);
  assert.equal(await owner.page.locator(".workspace-skip").isVisible(), false, "atlama bağlantısı belgeye basılmamalı");
  await owner.page.emulateMedia({ media: null });
  console.log("Hak ediş onayı ve PDF: tamam");

  // 2) Fotoğraf: teknisyen telefonda ekler, aynı panelde görür. İkinci turda tarayıcı WebP üretemez (iPhone davranışı).
  const job = await call(owner.context, "/api/service/jobs", "POST", { action: "create", title: "Pompa bakımı", customerName: "Liman Yapı", assignedUserId: members.find((m) => m.full_name === "Saha Teknisyeni").id });
  const field = await login(`teknik-${tag}`, { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });
  await field.page.goto(`/servis?job=${job.id}`);
  for (const [index, webp] of [true, false].entries()) {
    if (!webp) await field.page.evaluate(() => { const original = HTMLCanvasElement.prototype.toBlob; HTMLCanvasElement.prototype.toBlob = function (done, type, quality) { return original.call(this, done, type === "image/webp" ? "image/png" : type, quality); }; });
    await field.page.locator(".service-photos input[type=file]").setInputFiles({ name: "foto.jpg", mimeType: "image/jpeg", buffer: JPEG });
    await field.page.getByText("Fotoğraf eklendi.").waitFor();
    await field.page.locator(`.service-photo-list li:nth-child(${index + 1}) img`).waitFor();
    if (webp) await field.page.reload(), await field.page.locator(".service-photo-list img").first().waitFor();
  }
  assert.equal(await field.page.locator(".service-photo-list img").count(), 2);
  assert.ok(await field.page.locator(".service-photo-list img").first().evaluate((i) => i.complete && i.naturalWidth > 0), "fotoğraf önizlemesi açılıyor");
  const types = (await call(field.context, `/api/uploads?recordType=work_order&recordId=${job.id}`, "GET")).files.map((f) => f.content_type).sort();
  assert.deepEqual(types, ["image/jpeg", "image/webp"]);
  await field.page.locator(".service-photos").scrollIntoViewIfNeeded(); await shot(field.page, "saha-fotografi-375");
  console.log("Saha fotoğrafı (WebP ve JPEG yolu): tamam");

  // 3) Yerleşim gerilemeleri.
  const overlap = await field.page.locator(".cs-subtab").evaluateAll((tabs) => tabs.filter((t) => t.scrollWidth > t.clientWidth + 1).length);
  assert.equal(overlap, 0, "servis sekmeleri 375 px'te kesiliyor");
  assert.equal(await field.page.locator(".cs-sidebar").evaluate((e) => getComputedStyle(e).boxShadow), "none");
  await owner.page.setViewportSize({ width: 375, height: 812 });
  await owner.page.goto(`/servis?job=${job.id}`);
  await owner.page.locator(".service-savebar").waitFor(); await owner.page.waitForTimeout(600);
  const bar = await owner.page.locator(".service-savebar").boundingBox();
  assert.ok(bar.y + bar.height <= 812, `kayıt çubuğu ekranda sabit değil (y=${bar.y})`);
  await shot(owner.page, "servis-kayit-cubugu-375");
  await owner.page.setViewportSize({ width: 1280, height: 900 });

  // 4) IBAN: ilk tanım, değişiklik isteği ve firma ekranındaki uyarı.
  const note = "Şube müdürü telefonla teyit etti";
  assert.equal((await call(owner.context, "/api/organization", "POST", { iban: "TR330006100519786457841326", ibanConfirmationNote: note })).ibanPending, false);
  assert.equal((await call(owner.context, "/api/organization", "POST", { iban: "TR320010009999901234567890", ibanConfirmationNote: note })).ibanPending, true);
  assert.equal((await call(field.context, "/api/organization/logo", "GET")).branding.iban, null);
  await owner.page.goto("/panel#panel=company");
  await owner.page.locator(".iban-approval").waitFor(); await shot(owner.page, "iban-onay");
  console.log("Yerleşim ve IBAN: tamam");
} finally {
  await browser.close();
}
