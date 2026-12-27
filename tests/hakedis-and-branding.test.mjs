import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ExcelJS from "exceljs";
import { createHarness } from "./helpers/harness.mjs";

const h = await createHarness("hakedis-and-branding", {
  hakedisLib: "./lib/hakedis.ts",
  hakedisExport: "./lib/hakedis-export.ts",
  brandingLib: "./lib/org-branding.ts",
  hakedisRoute: "./app/api/hakedis/route.ts",
  hakedisIdRoute: "./app/api/hakedis/[id]/route.ts",
  logoRoute: "./app/api/organization/logo/route.ts",
  orgRoute: "./app/api/organization/route.ts",
});

const { api, sql, req, ctx } = h;

// Minimal valid 1x1 PNG (67 bytes)
const VALID_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

await h.user("prep_a", "org_a", "owner", "owner");
await h.user("approver_a", "org_a", "admin", "company_admin");
await h.user("member_a", "org_a", "member", "employee");
await h.user("owner_b", "org_b", "owner", "owner");

test("1. Saf tamsayı hak ediş hesaplaması: KDV, 4/10 & 9/10 tevkifat, teminat, avans ve net ödenecek", () => {
  const res4 = api.hakedisLib.calculateHakedis({
    contractAmountCents: 100_000_000, // 1.000.000,00 TL
    lines: [
      { boqItemId: "p1", prevQtyMilli: 100_000, currentQtyMilli: 50_000, unitPriceCents: 200_000 }, // prev 200k, curr 100k TL
      { boqItemId: "p2", prevQtyMilli: 0, currentQtyMilli: 25_500, unitPriceCents: 100_000 }, // curr 25.500 TL
    ],
    priceDiffCents: 450_000, // 4.500 TL -> subtotal = 130.000 TL (13.000.000 kr)
    advanceDeductionCents: 1_000_000, // 10.000 TL
    retentionBps: 500, // %5 -> 650.000 kr (6.500 TL)
    penaltyDeductionCents: 200_000, // 2.000 TL
    vatRate: 20, // %20 -> 2.600.000 kr (26.000 TL)
    tevkifatNum: 4, // 4/10 -> 1.040.000 kr, payableVat = 1.560.000 kr
  });

  assert.equal(res4.prevCumulativeCents, 20_000_000);
  assert.equal(res4.currentGrossCents, 12_550_000);
  assert.equal(res4.cumulativeGrossCents, 32_550_000);
  assert.equal(res4.contractCompletionPct, 32.55);
  assert.equal(res4.subtotalWithPriceDiffCents, 13_000_000);
  assert.equal(res4.vatCents, 2_600_000);
  assert.equal(res4.tevkifatCents, 1_040_000);
  assert.equal(res4.payableVatCents, 1_560_000);
  assert.equal(res4.retentionCents, 650_000);
  assert.equal(res4.totalDeductionsCents, 1_850_000);
  // 13.000.000 + 1.560.000 - 1.850.000 = 12.710.000 kr (127.100,00 TL)
  assert.equal(res4.netPayableCents, 12_710_000);

  // 9/10 Tevkifat senaryosu
  const res9 = api.hakedisLib.calculateHakedis({
    contractAmountCents: 50_000_000,
    lines: [{ boqItemId: "p1", prevQtyMilli: 0, currentQtyMilli: 10_000, unitPriceCents: 100_000 }], // 10.000 TL
    priceDiffCents: 0,
    advanceDeductionCents: 0,
    retentionBps: 300, // %3 = 300 TL
    penaltyDeductionCents: 0,
    vatRate: 20, // 2.000 TL
    tevkifatNum: 9, // 9/10 = 1.800 TL, payableVat = 200 TL
  });
  assert.equal(res9.vatCents, 200_000);
  assert.equal(res9.tevkifatCents, 180_000);
  assert.equal(res9.payableVatCents, 20_000);
  assert.equal(res9.retentionCents, 30_000);
  assert.equal(res9.netPayableCents, 990_000); // 10.000 + 200 - 300 = 9.900 TL
});

let contractId = "";
let boqItemId = "";
let report1Id = "";
let report2Id = "";

test("2. Sözleşme + keşif + Hak Ediş #1 oluşturma, SoD kontrolü, red/onay ve kilitleme (409)", async () => {
  // Create contract with formula-injection attempt in employerName & BOQ description to test Excel later
  const createContractRes = await api.hakedisRoute.POST(
    req(
      "prep_a",
      "/api/hakedis",
      "POST",
      {
        action: "create_contract",
        contractNo: "SZL-2026-01",
        title: "Mekanik Tesisat Taahhüt İşi",
        employerName: "=CMD|' /C calc'!A0",
        employerTaxNo: "1234567890",
        contractorName: "Teksanor Mühendislik A.Ş.",
        contractDate: "2026-01-15",
        contractAmountCents: 50_000_000,
        currency: "TRY",
        defaultVatRate: 20,
        defaultTevkifatNum: 4,
        defaultRetentionBps: 500,
        boqItems: [
          {
            pozNo: "15.100.1001",
            description: "+SUM(A1:A10) Galvaniz Kanal",
            unit: "m2",
            contractQtyMilli: 100_000, // 100 m2
            unitPriceCents: 500_000, // 5.000 TL/m2
          },
        ],
      },
      "org_a",
    ),
  );
  assert.equal(createContractRes.status, 201);
  const createdContract = await createContractRes.json();
  contractId = createdContract.id;
  boqItemId = createdContract.boqItemIds[0];
  assert.ok(contractId && boqItemId);

  // Create Hakedis #1 with 30 m2
  const createRep1 = await api.hakedisRoute.POST(
    req(
      "prep_a",
      "/api/hakedis",
      "POST",
      {
        action: "create_report",
        contractId,
        periodStart: "2026-02-01",
        periodEnd: "2026-02-28",
        notes: "=HYPERLINK(\"https://evil.example\",\"tıkla\")",
        measurements: [{ boqItemId, currentQtyMilli: 30_000, note: "@alert(1)" }],
      },
      "org_a",
    ),
  );
  assert.equal(createRep1.status, 201);
  const rep1 = await createRep1.json();
  report1Id = rep1.id;
  assert.equal(rep1.hakedisNo, 1);
  assert.equal(rep1.totals.currentGrossCents, 15_000_000); // 30 * 5.000 TL = 150.000 TL

  // Submit Hakedis #1
  const subRes = await api.hakedisIdRoute.PATCH(
    req("prep_a", `/api/hakedis/${report1Id}`, "PATCH", { action: "submit" }, "org_a"),
    ctx(report1Id),
  );
  assert.equal(subRes.status, 200);

  // Strict SoD: preparer/submitter CANNOT approve own hakedis -> 403
  const selfApprove = await api.hakedisIdRoute.PATCH(
    req("prep_a", `/api/hakedis/${report1Id}`, "PATCH", { action: "approve" }, "org_a"),
    ctx(report1Id),
  );
  assert.equal(selfApprove.status, 403);

  // Reject with missing/short note -> 400
  const shortReject = await api.hakedisIdRoute.PATCH(
    req("approver_a", `/api/hakedis/${report1Id}`, "PATCH", { action: "reject", decisionNote: "yok" }, "org_a"),
    ctx(report1Id),
  );
  assert.equal(shortReject.status, 400);

  // Reject with valid reason -> 200, then reopen -> 200, then re-submit -> 200
  const validReject = await api.hakedisIdRoute.PATCH(
    req(
      "approver_a",
      `/api/hakedis/${report1Id}`,
      "PATCH",
      { action: "reject", decisionNote: "Metraj eki eksik, kontrol edilsin." },
      "org_a",
    ),
    ctx(report1Id),
  );
  assert.equal(validReject.status, 200);

  const reopenRes = await api.hakedisIdRoute.PATCH(
    req("prep_a", `/api/hakedis/${report1Id}`, "PATCH", { action: "reopen" }, "org_a"),
    ctx(report1Id),
  );
  assert.equal(reopenRes.status, 200);

  const resubRes = await api.hakedisIdRoute.PATCH(
    req("prep_a", `/api/hakedis/${report1Id}`, "PATCH", { action: "submit" }, "org_a"),
    ctx(report1Id),
  );
  assert.equal(resubRes.status, 200);

  // Different authorized user approves -> 200
  const approveRes = await api.hakedisIdRoute.PATCH(
    req("approver_a", `/api/hakedis/${report1Id}`, "PATCH", { action: "approve", decisionNote: "Kontrol edildi, uygundur." }, "org_a"),
    ctx(report1Id),
  );
  assert.equal(approveRes.status, 200);

  // Approved hakedis is immutable: PATCH edit -> 409, DELETE -> 409
  const editApproved = await api.hakedisIdRoute.PATCH(
    req(
      "approver_a",
      `/api/hakedis/${report1Id}`,
      "PATCH",
      { action: "update", measurements: [{ boqItemId, currentQtyMilli: 99_000 }] },
      "org_a",
    ),
    ctx(report1Id),
  );
  assert.equal(editApproved.status, 409);

  const deleteApproved = await api.hakedisIdRoute.DELETE(
    req("approver_a", `/api/hakedis/${report1Id}`, "DELETE", undefined, "org_a"),
    ctx(report1Id),
  );
  assert.equal(deleteApproved.status, 409);
});

test("3. Çok dönemli Yeşil Defter otomatik devri: Onaylı Hak Ediş #1 -> Hak Ediş #2", async () => {
  const createRep2 = await api.hakedisRoute.POST(
    req(
      "prep_a",
      "/api/hakedis",
      "POST",
      {
        action: "create_report",
        contractId,
        periodStart: "2026-03-01",
        periodEnd: "2026-03-31",
        measurements: [{ boqItemId, currentQtyMilli: 25_000, note: "2. dönem montaj" }],
      },
      "org_a",
    ),
  );
  assert.equal(createRep2.status, 201);
  const rep2 = await createRep2.json();
  report2Id = rep2.id;
  assert.equal(rep2.hakedisNo, 2);
  // Previous approved 30 m2 (150.000 TL) + current 25 m2 (125.000 TL) = cumulative 55 m2 (275.000 TL)
  assert.equal(rep2.totals.prevCumulativeCents, 15_000_000);
  assert.equal(rep2.totals.currentGrossCents, 12_500_000);
  assert.equal(rep2.totals.cumulativeGrossCents, 27_500_000);
  assert.equal(rep2.totals.contractCompletionPct, 55);
  assert.equal(rep2.totals.lines[0].prevQtyMilli, 30_000);
  assert.equal(rep2.totals.lines[0].currentQtyMilli, 25_000);
  assert.equal(rep2.totals.lines[0].cumulativeQtyMilli, 55_000);
});

test("4. Sıkı organization_id izolasyonu: Org B, Org A'nın hak edişini okuyamaz/değiştiremez/dışa aktaramaz", async () => {
  // Cross-tenant GET using Org B header
  const getOther = await api.hakedisIdRoute.GET(
    req("owner_b", `/api/hakedis/${report1Id}`, "GET", undefined, "org_b"),
    ctx(report1Id),
  );
  assert.equal(getOther.status, 404);

  // Cross-tenant Excel export
  const exportOther = await api.hakedisIdRoute.GET(
    req("owner_b", `/api/hakedis/${report1Id}?format=xlsx`, "GET", undefined, "org_b"),
    ctx(report1Id),
  );
  assert.equal(exportOther.status, 404);

  // Cross-tenant PATCH using Org B header -> 404, using Org A header by Org B user -> 403
  const patchB = await api.hakedisIdRoute.PATCH(
    req("owner_b", `/api/hakedis/${report2Id}`, "PATCH", { action: "submit" }, "org_b"),
    ctx(report2Id),
  );
  assert.equal(patchB.status, 404);

  const patchSpoofOrg = await api.hakedisIdRoute.PATCH(
    req("owner_b", `/api/hakedis/${report2Id}`, "PATCH", { action: "submit" }, "org_a"),
    ctx(report2Id),
  );
  assert.equal(patchSpoofOrg.status, 403);
});

test("5. Kurumsal logo güvenliği (PNG kabul, SVG/XSS 400, >512KB 413, RBAC 403) ve IBAN doğrulama", async () => {
  // Non-manager employee cannot upload logo -> 403
  const empRes = await api.logoRoute.POST(
    req("member_a", "/api/organization/logo", "POST", { dataUrl: `data:image/png;base64,${VALID_PNG_BASE64}` }, "org_a"),
  );
  assert.equal(empRes.status, 403);

  // SVG / XSS rejected with 400
  const svgPayload = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString("base64");
  const svgRes = await api.logoRoute.POST(
    req("prep_a", "/api/organization/logo", "POST", { dataUrl: `data:image/svg+xml;base64,${svgPayload}`, fileName: "logo.svg" }, "org_a"),
  );
  assert.equal(svgRes.status, 400);

  // Disguised SVG with image/png mime rejected with 400 (magic bytes fail)
  const fakePngRes = await api.logoRoute.POST(
    req("prep_a", "/api/organization/logo", "POST", { dataUrl: `data:image/png;base64,${svgPayload}`, fileName: "logo.png" }, "org_a"),
  );
  assert.equal(fakePngRes.status, 400);

  // Oversized (> 512 KB) rejected with 413
  const bigBuf = Buffer.alloc(520 * 1024, 0x41);
  bigBuf[0] = 0x89;
  bigBuf[1] = 0x50;
  bigBuf[2] = 0x4e;
  bigBuf[3] = 0x47;
  const bigRes = await api.logoRoute.POST(
    req("prep_a", "/api/organization/logo", "POST", { dataUrl: `data:image/png;base64,${bigBuf.toString("base64")}`, fileName: "big.png" }, "org_a"),
  );
  assert.equal(bigRes.status, 413);

  // Valid PNG accepted -> 200 & persisted with audit log
  const okRes = await api.logoRoute.POST(
    req("prep_a", "/api/organization/logo", "POST", { dataUrl: `data:image/png;base64,${VALID_PNG_BASE64}`, fileName: "logo.png" }, "org_a"),
  );
  assert.equal(okRes.status, 200);
  const okJson = await okRes.json();
  assert.ok(okJson.branding.logo_data_url.startsWith("data:image/png;base64,"));

  const auditRow = sql
    .prepare("SELECT action, entity_type FROM audit_logs WHERE organization_id = ? AND action = 'upload_logo'")
    .get("org_a");
  assert.ok(auditRow, "Logo yükleme denetim kaydı yazılmalı");

  // Organization profile IBAN validation
  const badIban = await api.orgRoute.POST(
    req("prep_a", "/api/organization", "POST", { legalName: "Teksanor A.Ş.", iban: "TR0012345" }, "org_a"),
  );
  assert.equal(badIban.status, 400);

  // IBAN change without mandatory confirmation note (>= 10 chars) -> 400
  const missingNoteIban = await api.orgRoute.POST(
    req(
      "prep_a",
      "/api/organization",
      "POST",
      {
        legalName: "Teksanor Mühendislik A.Ş.",
        iban: "TR33 0006 1005 1978 6457 8413 26",
      },
      "org_a",
    ),
  );
  assert.equal(missingNoteIban.status, 400);

  const goodProfile = await api.orgRoute.POST(
    req(
      "prep_a",
      "/api/organization",
      "POST",
      {
        legalName: "Teksanor Mühendislik A.Ş.",
        taxOffice: "Büyük Mükellefler",
        taxNumber: "1234567890",
        brandColor: "#0A172A",
        signatoryName: "Mehmet Demir",
        signatoryTitle: "Genel Müdür",
        bankName: "T.C. Ziraat Bankası",
        iban: "TR33 0006 1005 1978 6457 8413 26",
        ibanConfirmationNote: "Mali işler müdürü telefon teyidi ile doğrulandı.",
      },
      "org_a",
    ),
  );
  assert.equal(goodProfile.status, 200);

  const ibanAudit = sql
    .prepare("SELECT details FROM audit_logs WHERE organization_id = ? AND entity_type = 'organization_profile' AND action = 'update' ORDER BY rowid DESC LIMIT 1")
    .get("org_a");
  assert.ok(ibanAudit && String(ibanAudit.details).includes("TR33****1326"), "IBAN değişikliği maskeli olarak denetim kaydına yazılmalı");
  assert.ok(!String(ibanAudit.details).includes("TR330006100519786457841326"), "Tam IBAN denetim metnine açık yazılmamalı");

  // Verify logo preserved after profile update
  const getBranding = await api.logoRoute.GET(req("prep_a", "/api/organization/logo", "GET", undefined, "org_a"));
  assert.equal(getBranding.status, 200);
  const brandingJson = await getBranding.json();
  assert.equal(brandingJson.branding.iban, "TR330006100519786457841326");
  assert.ok(brandingJson.branding.logo_data_url.startsWith("data:image/png;base64,"));
});

test("6. Resmi 5 sekmeli Excel (.xlsx) çıktısı ve formül enjeksiyonu koruması", async () => {
  const xlsxRes = await api.hakedisIdRoute.GET(
    req("prep_a", `/api/hakedis/${report1Id}?format=xlsx`, "GET", undefined, "org_a"),
    ctx(report1Id),
  );
  assert.equal(xlsxRes.status, 200);
  assert.match(xlsxRes.headers.get("content-type") ?? "", /spreadsheetml\.sheet/);

  const buf = Buffer.from(await xlsxRes.arrayBuffer());
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);

  const sheetNames = wb.worksheets.map((ws) => ws.name);
  assert.deepEqual(sheetNames, ["Kapak", "İcmal", "Yeşil Defter", "Metraj", "Kesinti ve İmza"]);

  // Verify formula injection strings are neutralized with leading apostrophe
  const kapak = wb.getWorksheet("Kapak");
  let foundSanitizedEmployer = false;
  kapak.eachRow((row) => {
    row.eachCell((cell) => {
      if (typeof cell.value === "string" && cell.value === "'=CMD|' /C calc'!A0") {
        foundSanitizedEmployer = true;
      }
      if (typeof cell.value === "string" && /^[=+\-@]/.test(cell.value)) {
        assert.fail(`Unsanitized formula cell found in Kapak: ${cell.value}`);
      }
    });
  });
  assert.ok(foundSanitizedEmployer, "İşveren adındaki =CMD formülü tek tırnak ile etkisizleştirilmeli");

  const metraj = wb.getWorksheet("Metraj");
  let foundSanitizedNote = false;
  metraj.eachRow((row) => {
    row.eachCell((cell) => {
      if (typeof cell.value === "string" && cell.value === "'@alert(1)") {
        foundSanitizedNote = true;
      }
    });
  });
  assert.ok(foundSanitizedNote, "Metraj notundaki @ formülü tek tırnak ile etkisizleştirilmeli");

  // Delete logo cleanly
  const delLogo = await api.logoRoute.DELETE(req("prep_a", "/api/organization/logo", "DELETE", undefined, "org_a"));
  assert.equal(delLogo.status, 200);
  const afterDel = await delLogo.json();
  assert.equal(afterDel.branding.logo_data_url, null);
});

test("7. Sözleşme miktarı aşım koruması (CONTRACT_QTY_OVERRUN 409) ve aşım onayı denetim kaydı", async () => {
  // prev = 30.000 milli (30 m2), contract = 100.000 milli (100 m2) -> current = 81.650 milli => cumulative 111.65%
  const blockedSave = await api.hakedisIdRoute.PATCH(
    req(
      "prep_a",
      `/api/hakedis/${report2Id}`,
      "PATCH",
      {
        action: "update",
        measurements: [{ boqItemId, currentQtyMilli: 81_650, note: "Ek imalat" }],
      },
      "org_a",
    ),
    ctx(report2Id),
  );
  assert.equal(blockedSave.status, 409);
  const blockedBody = await blockedSave.json();
  assert.equal(blockedBody.code, "CONTRACT_QTY_OVERRUN");
  assert.equal(blockedBody.overruns[0].overrunPct, 111.65);

  // Short reason still rejected -> 409
  const shortReasonSave = await api.hakedisIdRoute.PATCH(
    req(
      "prep_a",
      `/api/hakedis/${report2Id}`,
      "PATCH",
      {
        action: "update",
        overrunApproved: true,
        overrunReason: "kısa",
        measurements: [{ boqItemId, currentQtyMilli: 81_650 }],
      },
      "org_a",
    ),
    ctx(report2Id),
  );
  assert.equal(shortReasonSave.status, 409);

  // Explicit overrunApproved + >=10 char reason succeeds and writes audit_logs
  const approvedSave = await api.hakedisIdRoute.PATCH(
    req(
      "prep_a",
      `/api/hakedis/${report2Id}`,
      "PATCH",
      {
        action: "update",
        overrunApproved: true,
        overrunReason: "İşveren revize proje iş artışı tutanağı ile onaylandı.",
        measurements: [{ boqItemId, currentQtyMilli: 81_650 }],
      },
      "org_a",
    ),
    ctx(report2Id),
  );
  assert.equal(approvedSave.status, 200);

  // Submitting overrun report without explicit approval -> 409
  const blockedSubmit = await api.hakedisIdRoute.PATCH(
    req("prep_a", `/api/hakedis/${report2Id}`, "PATCH", { action: "submit" }, "org_a"),
    ctx(report2Id),
  );
  assert.equal(blockedSubmit.status, 409);
  assert.equal((await blockedSubmit.json()).code, "CONTRACT_QTY_OVERRUN");

  // Submitting with overrunApproved + valid reason -> 200 & audited
  const approvedSubmit = await api.hakedisIdRoute.PATCH(
    req(
      "prep_a",
      `/api/hakedis/${report2Id}`,
      "PATCH",
      {
        action: "submit",
        overrunApproved: true,
        overrunReason: "İşveren ek keşif onayı ile onaya gönderildi.",
      },
      "org_a",
    ),
    ctx(report2Id),
  );
  assert.equal(approvedSubmit.status, 200);
  const submitAudit = sql
    .prepare("SELECT details FROM audit_logs WHERE organization_id = ? AND entity_id = ? AND action = 'submit' ORDER BY rowid DESC LIMIT 1")
    .get("org_a", report2Id);
  assert.ok(submitAudit && String(submitAudit.details).includes("%111,65"), "Aşım onayı denetim kaydında Türkçe yüzde ile yer almalı");
});

test("8. Hak ediş biçimlendirme (-0, Türkçe yüzde virgülü) ve yinelenebilir migrasyon SQL güvenliği", () => {
  assert.ok(!api.hakedisLib.formatCents(-0, "TRY").startsWith("-"), "-0 asla eksi işaretiyle biçimlenmemeli");
  assert.ok(!api.hakedisLib.formatDeductionCents(0, "TRY").startsWith("-"), "0 kesinti -₺0,00 olarak yazılmamalı");
  assert.ok(api.hakedisLib.formatDeductionCents(500, "TRY").startsWith("-"));
  assert.equal(api.hakedisLib.formatPercentTr(46.47), "%46,47");

  // 20261226_hakedis_ve_logo.sql mevcut şema üzerinde tekrar çalıştırıldığında hata vermemeli
  const migrationSql = readFileSync(new URL("../db/migrations/20261226_hakedis_ve_logo.sql", import.meta.url), "utf8");
  sql.exec(migrationSql);
  sql.exec(migrationSql);
});

