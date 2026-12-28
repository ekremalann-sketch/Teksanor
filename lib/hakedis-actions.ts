// Hak ediş merkezi işlemleri: toplu poz ve dosya aktarımı, iş artışı, poz kütüphanesi, kayıtlı görünüm ve ödeyen taraf ödemeleri.
import { auditStatement, createId, getDb } from "./db";
import { optionalCalendarDate } from "./dates";
import { todayTr } from "./format-tr";
import {
  assertDate, assertInt, assertRateMpct, assertUnit, boqAmountCents, DEDUCTION_CATEGORIES, formatCents, FULL_PROGRESS_MILLI, HakedisValidationError, LINE_KINDS, loadContract,
  MAX_QTY_MILLI, measurementStatements, recalculateReport, type HakedisBoqItem, type HakedisReport, type LineKind,
} from "./hakedis";
import { cleanText, readRows } from "./hakedis-input";
import { pozKey } from "./hakedis-types";
import { isMeaningfulNote, safeNote } from "./notes";

type Raw = Record<string, unknown>;
type Actor = { orgId: string; userId: string; fullName: string; profile: string };
export const MAX_IMPORT_ROWS = 2000;
const APPROVERS = ["owner", "company_admin", "ceo", "finance"];
const IN_USE = `EXISTS (SELECT 1 FROM hakedis_measurements m JOIN hakedis_reports r ON r.id = m.report_id
  WHERE m.boq_item_id = hakedis_boq_items.id AND r.status IN ('onay_bekliyor', 'onaylandi') AND m.cumulative_qty_milli <> 0)`;
const conflict = (message: string) => new HakedisValidationError(message, 409);
const missing = (message: string) => new HakedisValidationError(message, 404);

type BoqValues = { poz_no: string; description: string; unit: string; contract_qty_milli: number; unit_price_cents: number; section: string; line_kind: LineKind };
const BOQ_KEYS = ["poz_no", "description", "unit", "contract_qty_milli", "unit_price_cents", "section", "line_kind"] as const;
const pick = (item: HakedisBoqItem | BoqValues): BoqValues => ({ poz_no: item.poz_no, description: item.description, unit: item.unit, contract_qty_milli: Number(item.contract_qty_milli), unit_price_cents: Number(item.unit_price_cents), section: item.section ?? "", line_kind: item.line_kind ?? "birim" });
const same = (a: BoqValues, b: BoqValues) => BOQ_KEYS.every((key) => a[key] === b[key]);

export function readBoqValues(row: Raw, label: string, fallback?: BoqValues): BoqValues {
  const line_kind = LINE_KINDS.find((kind) => kind === (row.lineKind ?? fallback?.line_kind ?? "birim"));
  if (!line_kind) throw new HakedisValidationError(`${label}: ödeme biçimi geçersiz.`);
  const values: BoqValues = {
    poz_no: cleanText(row.pozNo ?? fallback?.poz_no, 60), description: cleanText(row.description ?? fallback?.description, 240),
    unit: line_kind === "goturu" ? "%" : assertUnit(row.unit ?? fallback?.unit ?? "adet"),
    // Götürü satırın sözleşme miktarı her zaman %100'dür; birim fiyat alanı o satırın toplam bedelidir.
    contract_qty_milli: line_kind === "goturu" ? FULL_PROGRESS_MILLI : assertInt(row.contractQtyMilli ?? fallback?.contract_qty_milli ?? 0, `${label} miktarı`, { min: 0, max: MAX_QTY_MILLI }),
    unit_price_cents: assertInt(row.unitPriceCents ?? fallback?.unit_price_cents ?? 0, `${label} fiyatı`, { min: 0 }),
    section: cleanText(row.section ?? fallback?.section, 120), line_kind,
  };
  if (!values.poz_no || !values.description) throw new HakedisValidationError(`${label}: poz numarası ve tanım zorunludur.`);
  boqAmountCents({ ...values, unit_price_cents: values.unit_price_cents });
  return values;
}

/** Pozları tek işlemde ekler veya günceller. Aynı numaralı poz ikinci kez açılmaz; onaylı dönemde kullanılan poz değişmez. */
async function importBoq(body: Raw, actor: Actor) {
  const { orgId, userId } = actor, db = getDb();
  const contract = await loadContract(orgId, cleanText(body.contractId, 80));
  if (!contract) throw missing("Sözleşme bulunamadı.");
  if (contract.status !== "aktif") throw conflict("Tamamlanan veya iptal edilen sözleşmenin pozları değiştirilemez.");
  const rows = readRows(body.rows, MAX_IMPORT_ROWS, "Poz");
  if (!rows.length) throw new HakedisValidationError("Aktarılacak satır seçin.");
  const items = (await db.prepare(`SELECT hakedis_boq_items.*, ${IN_USE} AS locked FROM hakedis_boq_items WHERE organization_id = ? AND contract_id = ? ORDER BY sort_order`).bind(orgId, contract.id).all<HakedisBoqItem>()).results;
  const byKey = new Map(items.map((item) => [pozKey(item.poz_no), item])), byId = new Map(items.map((item) => [item.id, item])), seen = new Set<string>();
  const added: Array<BoqValues & { id: string; sort_order: number }> = [], changed: Array<{ id: string; before: BoqValues; after: BoqValues }> = [], locked: string[] = [];
  let order = items.reduce((max, item) => Math.max(max, Number(item.sort_order)), 0), unchanged = 0;
  for (const [index, row] of rows.entries()) {
    const current = row.id ? byId.get(cleanText(row.id, 80)) : byKey.get(pozKey(cleanText(row.pozNo, 60)));
    if (row.id && !current) throw conflict("Pozlardan biri bu sırada silinmiş. Sayfayı yenileyin.");
    const after = readBoqValues(row, `Satır ${index + 1}`, current ? pick(current) : undefined), key = pozKey(after.poz_no);
    const owner = byKey.get(key);
    if (seen.has(key) || (owner && owner.id !== current?.id)) throw conflict(`${after.poz_no} numarası birden çok satırda var. Bir poz numarası bir kez kullanılır.`);
    seen.add(key);
    if (!current) { added.push({ ...after, id: createId("hkb"), sort_order: ++order }); continue; }
    const before = pick(current);
    if (same(before, after)) { unchanged += 1; continue; }
    // Bölüm adı hesaba girmez; kullanılan pozda yalnız o değişebilir.
    if (current.locked && !same({ ...before, section: "" }, { ...after, section: "" })) { locked.push(current.poz_no); continue; }
    changed.push({ id: current.id, before, after });
  }
  if (locked.length) throw conflict(`Onaydaki veya onaylı hak edişte kullanılan pozlar değiştirilemez: ${locked.slice(0, 8).join(", ")}${locked.length > 8 ? ` ve ${locked.length - 8} poz daha` : ""}. Bu satırları seçimden çıkarın.`);
  if (!added.length && !changed.length) return { ok: true, added: 0, changed: 0, unchanged };
  const importId = createId("hki"), fileName = cleanText(body.fileName, 160) || "Tablo düzenlemesi", version = Number(contract.boq_version ?? 0);
  const values = (key: string) => `json_extract(j.value, '$.${key}')`;
  const guard = "EXISTS (SELECT 1 FROM hakedis_imports WHERE id = ?)";
  const results = await db.batch([
    // Okuma ile yazma arasında pozlar değiştiyse aktarımın hiçbir satırı yazılmaz.
    db.prepare(`INSERT INTO hakedis_imports (id, organization_id, contract_id, kind, file_name, added_count, changed_count, undo_json, created_by)
      SELECT ?, ?, ?, 'poz', ?, ?, ?, ?, ? WHERE (SELECT boq_version FROM hakedis_contracts WHERE id = ? AND organization_id = ?) = ? RETURNING id`)
      .bind(importId, orgId, contract.id, fileName, added.length, changed.length, JSON.stringify({ added: added.map(({ id, ...row }) => ({ id, after: pick(row) })), changed }), userId, contract.id, orgId, version),
    auditStatement(userId, "import", "hakedis_contract", contract.id, `${contract.contract_no}: ${fileName} ile ${added.length} poz eklendi, ${changed.length} poz değişti.`, orgId, true),
    db.prepare(`UPDATE hakedis_contracts SET boq_version = boq_version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND ${guard}`).bind(contract.id, importId),
    db.prepare(`INSERT INTO hakedis_boq_items (id, organization_id, contract_id, sort_order, ${BOQ_KEYS.join(", ")})
      SELECT ${values("id")}, ?, ?, ${values("sort_order")}, ${BOQ_KEYS.map(values).join(", ")} FROM json_each(?) j WHERE ${guard}`).bind(orgId, contract.id, JSON.stringify(added), importId),
    db.prepare(`UPDATE hakedis_boq_items SET (${BOQ_KEYS.join(", ")}) = (SELECT ${BOQ_KEYS.map((key) => values(`after.${key}`)).join(", ")} FROM json_each(?) j WHERE ${values("id")} = hakedis_boq_items.id)
      WHERE organization_id = ? AND id IN (SELECT ${values("id")} FROM json_each(?) j) AND ${guard}`).bind(JSON.stringify(changed), orgId, JSON.stringify(changed), importId),
    ...draftEditors(orgId, contract.id, userId, guard, importId),
  ]);
  if (!results[0].results?.length) throw conflict("Pozlar bu sırada başka bir işlemle değişti. Sayfayı yenileyip aktarımı yeniden başlatın.");
  return { ok: true, importId, added: added.length, changed: changed.length, unchanged };
}

/** Poz veya fiyat değiştiren kişi, etkilenen taslakları onaylayamaz. */
export function draftEditors(orgId: string, contractId: string, userId: string, guard: string, value: string) {
  return [getDb().prepare(`INSERT INTO hakedis_report_editors (report_id, organization_id, user_id)
    SELECT r.id, r.organization_id, ? FROM hakedis_reports r WHERE r.organization_id = ? AND r.contract_id = ? AND r.status IN ('taslak', 'reddedildi') AND ${guard}
    ON CONFLICT(report_id, user_id) DO UPDATE SET last_edited_at = CURRENT_TIMESTAMP`).bind(userId, orgId, contractId, value)];
}

type Undo = { added?: Array<{ id: string; after: BoqValues }>; changed?: Array<{ id: string; before: BoqValues; after: BoqValues }>; quantities?: Array<{ id: string; before: number; after: number }> };

async function undoImport(body: Raw, actor: Actor) {
  const { orgId, userId } = actor, db = getDb();
  const row = await db.prepare("SELECT * FROM hakedis_imports WHERE id = ? AND organization_id = ?").bind(cleanText(body.importId, 80), orgId).first<{ id: string; contract_id: string; report_id: string | null; kind: string; file_name: string; undo_json: string; undone_at: string | null }>();
  if (!row) throw missing("Aktarım kaydı bulunamadı.");
  if (row.undone_at) throw conflict("Bu aktarım daha önce geri alınmış.");
  const undo = JSON.parse(row.undo_json) as Undo;
  const claim = (extra: string, values: unknown[]) => db.prepare(`UPDATE hakedis_imports SET undone_at = CURRENT_TIMESTAMP, undone_by = ? WHERE id = ? AND organization_id = ? AND undone_at IS NULL AND ${extra} RETURNING id`).bind(userId, row.id, orgId, ...values);
  const audit = auditStatement(userId, "undo", "hakedis_contract", row.contract_id, `Aktarım geri alındı: ${row.file_name}`, orgId, true);

  if (row.kind === "metraj") {
    const report = await db.prepare("SELECT * FROM hakedis_reports WHERE id = ? AND organization_id = ?").bind(row.report_id, orgId).first<HakedisReport>();
    if (!report || !["taslak", "reddedildi"].includes(report.status)) throw conflict("Hak ediş onaya gönderildiği için aktarım geri alınamaz.");
    return writeQuantities(report, actor, new Map((undo.quantities ?? []).map((item) => [item.id, { value: item.before, expected: item.after }])), [], claim, audit);
  }

  const ids = [...(undo.added ?? []).map((item) => item.id), ...(undo.changed ?? []).map((item) => item.id)];
  const now = new Map((await db.prepare(`SELECT hakedis_boq_items.*, ${IN_USE} AS locked FROM hakedis_boq_items WHERE organization_id = ? AND id IN (SELECT value FROM json_each(?))`).bind(orgId, JSON.stringify(ids)).all<HakedisBoqItem>()).results.map((item) => [item.id, item]));
  if ([...now.values()].some((item) => item.locked)) throw conflict("Aktarılan pozlardan biri onaydaki veya onaylı hak edişe girmiş; aktarım geri alınamaz.");
  if ([...(undo.added ?? []), ...(undo.changed ?? [])].some((item) => { const current = now.get(item.id); return !current || !same(pick(current), item.after); })) throw conflict("Aktarılan pozlar sonradan değiştirilmiş; aktarım geri alınamaz. Pozları elle düzeltin.");
  const contract = await loadContract(orgId, row.contract_id), guard = "(SELECT undone_at FROM hakedis_imports WHERE id = ?) IS NOT NULL";
  const results = await db.batch([
    claim(`(SELECT boq_version FROM hakedis_contracts WHERE id = ?) = ? AND NOT EXISTS (SELECT 1 FROM hakedis_boq_items WHERE id IN (SELECT value FROM json_each(?)) AND ${IN_USE})`, [row.contract_id, Number(contract?.boq_version ?? 0), JSON.stringify(ids)]),
    audit,
    db.prepare(`UPDATE hakedis_contracts SET boq_version = boq_version + 1 WHERE id = ? AND changes() > 0`).bind(row.contract_id),
    db.prepare(`DELETE FROM hakedis_boq_items WHERE organization_id = ? AND id IN (SELECT value FROM json_each(?)) AND ${guard}`).bind(orgId, JSON.stringify((undo.added ?? []).map((item) => item.id)), row.id),
    db.prepare(`UPDATE hakedis_boq_items SET (${BOQ_KEYS.join(", ")}) = (SELECT ${BOQ_KEYS.map((key) => `json_extract(j.value, '$.before.${key}')`).join(", ")} FROM json_each(?) j WHERE json_extract(j.value, '$.id') = hakedis_boq_items.id)
      WHERE organization_id = ? AND id IN (SELECT json_extract(value, '$.id') FROM json_each(?)) AND ${guard}`).bind(JSON.stringify(undo.changed ?? []), orgId, JSON.stringify(undo.changed ?? []), row.id),
    ...draftEditors(orgId, row.contract_id, userId, guard, row.id),
  ]);
  if (!results[0].results?.length) throw conflict("Aktarım bu sırada değişti. Sayfayı yenileyin.");
  return { ok: true };
}

type Quantity = { value: number; expected?: number; note?: string };
async function writeQuantities(report: HakedisReport, actor: Actor, wanted: Map<string, Quantity>, before: unknown[], first: (extra: string, values: unknown[]) => ReturnType<ReturnType<typeof getDb>["prepare"]>, audit: ReturnType<ReturnType<typeof getDb>["prepare"]>) {
  const { orgId, userId } = actor, db = getDb();
  const contract = await loadContract(orgId, report.contract_id);
  if (!contract) throw missing("Sözleşme bulunamadı.");
  const fresh = await recalculateReport(orgId, report, contract, { quantities: new Map([...wanted].map(([id, row]) => [id, { currentQtyMilli: row.value, note: row.note }])) });
  const token = createId("hke"), written = { sql: "EXISTS (SELECT 1 FROM hakedis_reports WHERE id = ? AND edit_token = ?)", values: [report.id, token] };
  if ([...wanted].some(([id, row]) => row.expected !== undefined && Number(fresh.stored.get(id)?.current_qty_milli ?? 0) !== row.expected)) throw conflict("Aktarılan miktarlar sonradan değiştirilmiş; aktarım geri alınamaz.");
  const results = await db.batch([
    db.prepare(`UPDATE hakedis_reports SET edit_token = ?, version = version + 1, price_diff_cents = ?, extra_deductions_cents = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND organization_id = ? AND status IN ('taslak', 'reddedildi') AND version = ? RETURNING id`).bind(token, fresh.priceDiffCents, fresh.extraDeductionsCents, report.id, orgId, report.version),
    first(written.sql, written.values),
    audit,
    db.prepare(`INSERT INTO hakedis_report_editors (report_id, organization_id, user_id) SELECT ?, ?, ? WHERE ${written.sql}
      ON CONFLICT(report_id, user_id) DO UPDATE SET last_edited_at = CURRENT_TIMESTAMP`).bind(report.id, orgId, userId, ...written.values),
    ...measurementStatements(orgId, report.id, fresh.lines, written),
  ]);
  if (!results[0].results?.length || !results[1].results?.length) throw conflict("Hak ediş bu sırada başka bir işlemle değişti. Yenileyip tekrar deneyin.");
  return { ok: true, changed: wanted.size, overruns: fresh.overruns.length, before: before.length };
}

async function importMeasurements(body: Raw, actor: Actor) {
  const { orgId, userId } = actor, db = getDb();
  const report = await db.prepare("SELECT * FROM hakedis_reports WHERE id = ? AND organization_id = ?").bind(cleanText(body.reportId, 80), orgId).first<HakedisReport>();
  if (!report) throw missing("Hak ediş dönemi bulunamadı.");
  if (!["taslak", "reddedildi"].includes(report.status)) throw conflict("Metraj yalnız taslak veya reddedilmiş döneme aktarılır.");
  const rows = readRows(body.rows, MAX_IMPORT_ROWS, "Metraj");
  if (!rows.length) throw new HakedisValidationError("Aktarılacak satır seçin.");
  const wanted = new Map<string, Quantity>();
  for (const row of rows) {
    const id = cleanText(row.boqItemId, 80);
    if (wanted.has(id)) throw conflict("Aynı poz birden çok satırda var.");
    wanted.set(id, { value: assertInt(row.currentQtyMilli, "Bu dönem miktarı", { min: -MAX_QTY_MILLI, max: MAX_QTY_MILLI }), note: row.note === undefined ? undefined : cleanText(row.note, 300) });
  }
  const known = (await db.prepare(`SELECT b.id, b.poz_no, COALESCE(m.current_qty_milli, 0) AS qty, EXISTS (SELECT 1 FROM hakedis_takeoffs t WHERE t.report_id = ? AND t.boq_item_id = b.id) AS measured
    FROM hakedis_boq_items b LEFT JOIN hakedis_measurements m ON m.boq_item_id = b.id AND m.report_id = ? WHERE b.organization_id = ? AND b.contract_id = ?`)
    .bind(report.id, report.id, orgId, report.contract_id).all<{ id: string; poz_no: string; qty: number; measured: number }>()).results.filter((item) => wanted.has(item.id));
  if (known.length !== wanted.size) throw conflict("Satırlardan biri bu sözleşmenin pozu değil. Önce pozları aktarın.");
  const measured = known.filter((item) => item.measured).map((item) => item.poz_no);
  if (measured.length) throw conflict(`Miktarı metraj cetvelinden gelen pozlara dosyadan miktar yazılamaz: ${measured.slice(0, 8).join(", ")}.`);
  const importId = createId("hki"), fileName = cleanText(body.fileName, 160) || "Metraj dosyası";
  const quantities = known.map((item) => ({ id: item.id, before: Number(item.qty), after: wanted.get(item.id)!.value }));
  const result = await writeQuantities(report, actor, wanted, quantities,
    (sql, values) => db.prepare(`INSERT INTO hakedis_imports (id, organization_id, contract_id, report_id, kind, file_name, changed_count, undo_json, created_by)
      SELECT ?, ?, ?, ?, 'metraj', ?, ?, ?, ? WHERE ${sql} RETURNING id`).bind(importId, orgId, report.contract_id, report.id, fileName, quantities.length, JSON.stringify({ quantities }), userId, ...values),
    auditStatement(userId, "import", "hakedis_report", report.id, `Hak ediş #${report.hakedis_no}: ${fileName} ile ${quantities.length} pozun miktarı aktarıldı.`, orgId, true));
  return { ...result, importId };
}

async function bulkBoq(body: Raw, actor: Actor) {
  const { orgId, userId } = actor, db = getDb();
  const contractId = cleanText(body.contractId, 80), op = String(body.op);
  const ids = (Array.isArray(body.ids) ? body.ids : []).map((id) => cleanText(id, 80)).slice(0, MAX_IMPORT_ROWS);
  if (!ids.length) throw new HakedisValidationError("Önce poz seçin.");
  const items = (await db.prepare("SELECT * FROM hakedis_boq_items WHERE organization_id = ? AND contract_id = ? AND id IN (SELECT value FROM json_each(?))").bind(orgId, contractId, JSON.stringify(ids)).all<HakedisBoqItem>()).results;
  if (items.length !== new Set(ids).size) throw missing("Seçilen pozlardan biri bulunamadı.");
  if (op === "section") return importBoq({ contractId, fileName: "Toplu bölüm değişikliği", rows: items.map((item) => ({ id: item.id, section: cleanText(body.value, 120) })) }, actor);
  if (op === "price") {
    const pct = assertInt(body.value, "Fiyat değişimi", { min: -100_000, max: 1_000_000 });
    return importBoq({ contractId, fileName: `Toplu fiyat değişikliği (%${(pct / 1000).toLocaleString("tr-TR")})`, rows: items.map((item) => ({ id: item.id, unitPriceCents: Math.round(Number(item.unit_price_cents) * (1 + pct / 100_000)) })) }, actor);
  }
  if (op === "order") {
    await db.batch([
      db.prepare("UPDATE hakedis_boq_items SET sort_order = (SELECT key + 1 FROM json_each(?) WHERE value = hakedis_boq_items.id) WHERE organization_id = ? AND contract_id = ? AND id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(ids), orgId, contractId, JSON.stringify(ids)),
      auditStatement(userId, "update", "hakedis_contract", contractId, `${ids.length} pozun sırası değişti.`, orgId, true),
    ]);
    return { ok: true };
  }
  if (op !== "delete") throw new HakedisValidationError("Geçersiz toplu işlem.");
  const [removed] = await db.batch([
    db.prepare(`DELETE FROM hakedis_boq_items WHERE organization_id = ? AND contract_id = ? AND id IN (SELECT value FROM json_each(?))
      AND NOT EXISTS (SELECT 1 FROM hakedis_measurements m JOIN hakedis_reports r ON r.id = m.report_id WHERE m.boq_item_id IN (SELECT value FROM json_each(?)) AND r.status IN ('onay_bekliyor', 'onaylandi') AND m.cumulative_qty_milli <> 0) RETURNING id`)
      .bind(orgId, contractId, JSON.stringify(ids), JSON.stringify(ids)),
    auditStatement(userId, "delete", "hakedis_contract", contractId, `${ids.length} poz toplu silindi: ${items.slice(0, 20).map((item) => item.poz_no).join(", ")}`, orgId, true),
    db.prepare("UPDATE hakedis_contracts SET boq_version = boq_version + 1 WHERE id = ? AND organization_id = ? AND changes() > 0").bind(contractId, orgId),
    ...draftEditors(orgId, contractId, userId, "changes() > 0 AND ? <> ''", contractId),
  ]);
  if (!removed.results?.length) throw conflict("Seçilen pozlardan biri onaydaki veya onaylı hak edişte kullanılmış; hiçbiri silinmedi.");
  return { ok: true, removed: removed.results.length };
}

async function changeOrder(action: string, body: Raw, actor: Actor) {
  const { orgId, userId } = actor, db = getDb();
  if (action === "add_change") {
    const contract = await loadContract(orgId, cleanText(body.contractId, 80));
    if (!contract) throw missing("Sözleşme bulunamadı.");
    if (contract.status !== "aktif") throw conflict("Yalnız aktif sözleşmeye iş artışı veya eksilişi yazılır.");
    const amount = assertInt(body.amountCents ?? 0, "Tutar"), days = assertInt(body.extraDays ?? 0, "Süre (gün)", { min: 0, max: 3650 }), reason = cleanText(body.reason, 300);
    if (!amount && !days) throw new HakedisValidationError("Tutar veya ek süre girin.");
    if (contract.contract_amount_cents + amount < 0) throw new HakedisValidationError("İş eksilişi sözleşme bedelinden büyük olamaz.");
    if (!isMeaningfulNote(reason)) throw new HakedisValidationError("Gerekçeyi en az 10 karakterle yazın.");
    const id = createId("hkx");
    await db.batch([
      db.prepare("INSERT INTO hakedis_changes (id, organization_id, contract_id, change_date, amount_cents, extra_days, reason, document_ref, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(id, orgId, contract.id, assertDate(body.changeDate, "Tarih"), amount, days, reason, cleanText(body.documentRef, 120), userId),
      auditStatement(userId, "create", "hakedis_contract", contract.id, `${contract.contract_no}: ${formatCents(amount, contract.currency)} iş ${amount < 0 ? "eksilişi" : "artışı"} onaya sunuldu. ${safeNote(reason)}`, orgId, true),
    ]);
    return { ok: true, id };
  }
  const id = cleanText(body.id, 80), approve = body.approve === true;
  const change = await db.prepare("SELECT * FROM hakedis_changes WHERE id = ? AND organization_id = ?").bind(id, orgId).first<{ contract_id: string; created_by: string; status: string; amount_cents: number }>();
  if (!change) throw missing("Kayıt bulunamadı.");
  if (change.created_by === userId) throw new HakedisValidationError("Görevler ayrılığı: iş artışını veya eksilişini kaydeden kişi onaylayamaz.", 403);
  if (!APPROVERS.includes(actor.profile)) throw new HakedisValidationError("Bu karar için yönetici veya finans yetkisi gerekir.", 403);
  const results = await db.batch([
    db.prepare("UPDATE hakedis_changes SET status = ?, decided_by = ?, decided_at = CURRENT_TIMESTAMP WHERE id = ? AND organization_id = ? AND status = 'bekliyor' RETURNING id").bind(approve ? "onaylandi" : "reddedildi", userId, id, orgId),
    auditStatement(userId, approve ? "approve" : "reject", "hakedis_contract", change.contract_id, `${formatCents(change.amount_cents)} iş artışı/eksilişi ${approve ? "onaylandı; sözleşme bedeline yansıdı" : "reddedildi"}.`, orgId, true),
    db.prepare("UPDATE hakedis_contracts SET boq_version = boq_version + 1 WHERE id = ? AND organization_id = ? AND changes() > 0").bind(change.contract_id, orgId),
  ]);
  if (!results[0].results?.length) throw conflict("Bu kayıt için daha önce karar verilmiş.");
  return { ok: true };
}

async function payablePayment(action: string, body: Raw, actor: Actor) {
  const { orgId, userId } = actor, db = getDb();
  if (!APPROVERS.includes(actor.profile)) throw new HakedisValidationError("Ödeme kaydı için yönetici veya finans yetkisi gerekir.", 403);
  if (action === "void_payable_payment") {
    const reason = cleanText(body.reason, 250);
    if (reason.length < 5) throw new HakedisValidationError("İptal gerekçesi en az 5 karakter olmalıdır.");
    const paid = await db.prepare("SELECT * FROM hakedis_payable_payments WHERE id = ? AND organization_id = ? AND amount_cents > 0").bind(cleanText(body.id, 80), orgId).first<{ id: string; payable_id: string; amount_cents: number; method: string }>();
    if (!paid) throw missing("Ödeme kaydı bulunamadı.");
    const results = await db.batch([
      db.prepare("INSERT INTO hakedis_payable_payments (id, organization_id, payable_id, amount_cents, method, paid_on, note, request_id, actor_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(organization_id, request_id) DO NOTHING RETURNING id")
        .bind(createId("hkq"), orgId, paid.payable_id, -paid.amount_cents, paid.method, todayTr(), `İptal: ${reason}`, `void:${paid.id}`, userId),
      db.prepare("UPDATE hakedis_payables SET paid_cents = paid_cents - ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND organization_id = ? AND changes() > 0").bind(paid.amount_cents, paid.payable_id, orgId),
      auditStatement(userId, "void", "hakedis_payable", paid.payable_id, `Ödeme iptal edildi: ${formatCents(paid.amount_cents)}. ${safeNote(reason)}`, orgId, true),
    ]);
    if (!results[0].results?.length) throw conflict("Bu ödeme daha önce iptal edilmiş.");
    return { ok: true };
  }
  const payableId = cleanText(body.payableId, 80), amount = assertInt(body.amountCents, "Ödeme tutarı", { min: 1 }), requestId = cleanText(body.requestId, 100), method = cleanText(body.method || "havale", 20);
  if (!/^[A-Za-z0-9_-]{4,100}$/.test(requestId)) throw new HakedisValidationError("İstek kimliği eksik. Sayfayı yenileyin.");
  if (!["havale", "eft", "nakit", "kart", "cek", "senet", "diger"].includes(method)) throw new HakedisValidationError("Geçersiz ödeme yöntemi.");
  const paidOn = optionalCalendarDate(body.paidOn) ?? todayTr();
  if (paidOn > todayTr()) throw new HakedisValidationError("İleri tarihli ödeme kaydedilemez.");
  const seen = await db.prepare("SELECT payable_id, amount_cents FROM hakedis_payable_payments WHERE organization_id = ? AND request_id = ?").bind(orgId, requestId).first<{ payable_id: string; amount_cents: number }>();
  if (seen) { if (seen.payable_id === payableId && seen.amount_cents === amount) return { ok: true, duplicate: true }; throw conflict("Bu istek kimliği başka bir ödeme için kullanılmış."); }
  const payable = await db.prepare("SELECT currency, creditor_name FROM hakedis_payables WHERE id = ? AND organization_id = ?").bind(payableId, orgId).first<{ currency: string; creditor_name: string }>();
  if (!payable) throw missing("Borç kaydı bulunamadı.");
  const results = await db.batch([
    db.prepare("UPDATE hakedis_payables SET paid_cents = paid_cents + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND organization_id = ? AND paid_cents + ? <= amount_cents RETURNING id").bind(amount, payableId, orgId, amount),
    db.prepare("INSERT INTO hakedis_payable_payments (id, organization_id, payable_id, amount_cents, method, paid_on, note, request_id, actor_id) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE changes() > 0")
      .bind(createId("hkq"), orgId, payableId, amount, method, paidOn, cleanText(body.note, 300), requestId, userId),
    auditStatement(userId, "create", "hakedis_payable", payableId, `${payable.creditor_name} için ${formatCents(amount, payable.currency)} ödeme kaydedildi (${method}).`, orgId, true),
  ]);
  if (!results[0].results?.length) throw conflict("Ödeme, kalan borcu aşamaz.");
  return { ok: true };
}

async function saveLibrary(body: Raw, actor: Actor) {
  const { orgId, userId } = actor, db = getDb();
  const rows = readRows(body.rows, MAX_IMPORT_ROWS, "Poz").map((row, index) => { const values = readBoqValues({ ...row, contractQtyMilli: 0, lineKind: "birim" }, `Satır ${index + 1}`); return { ...values, id: createId("hkl"), key: pozKey(values.poz_no) }; });
  if (!rows.length) throw new HakedisValidationError("Kaydedilecek poz seçin.");
  if (new Set(rows.map((row) => row.key)).size !== rows.length) throw conflict("Aynı poz numarası birden çok satırda var.");
  const col = (key: string) => `json_extract(j.value, '$.${key}')`;
  await db.batch([
    db.prepare(`INSERT INTO hakedis_library (id, organization_id, poz_key, poz_no, description, unit, section, unit_price_cents)
      SELECT ${col("id")}, ?, ${["key", "poz_no", "description", "unit", "section", "unit_price_cents"].map(col).join(", ")} FROM json_each(?) j WHERE 1 = 1
      ON CONFLICT(organization_id, poz_key) DO UPDATE SET poz_no = excluded.poz_no, description = excluded.description, unit = excluded.unit, section = excluded.section, unit_price_cents = excluded.unit_price_cents, updated_at = CURRENT_TIMESTAMP`).bind(orgId, JSON.stringify(rows)),
    auditStatement(userId, "update", "hakedis_library", orgId, `Poz kütüphanesine ${rows.length} poz yazıldı.`, orgId, true),
  ]);
  return { ok: true, saved: rows.length };
}

/** Bilinen işlemse sonucunu, değilse null döndürür. */
export async function hakedisCenterAction(action: string, body: Raw, actor: Actor): Promise<Raw | null> {
  const { orgId, userId } = actor, db = getDb();
  const name = () => { const value = cleanText(body.name, 80); if (value.length < 2) throw new HakedisValidationError("Ad en az 2 karakter olmalıdır."); return value; };
  switch (action) {
    case "import_boq": return importBoq(body, actor);
    case "import_measurements": return importMeasurements(body, actor);
    case "undo_import": return undoImport(body, actor);
    case "bulk_boq": return bulkBoq(body, actor);
    case "add_change": case "decide_change": return changeOrder(action, body, actor);
    case "pay_payable": case "void_payable_payment": return payablePayment(action, body, actor);
    case "save_library": return saveLibrary(body, actor);
    case "delete_library":
      await db.prepare("DELETE FROM hakedis_library WHERE organization_id = ? AND id IN (SELECT value FROM json_each(?))").bind(orgId, JSON.stringify(Array.isArray(body.ids) ? body.ids.map(String).slice(0, MAX_IMPORT_ROWS) : [])).run();
      return { ok: true };
    case "save_import_template": {
      const mapping = JSON.stringify(body.mapping ?? {}), kind = cleanText(body.kind, 20);
      if (mapping.length > 4000 || !["poz", "metraj", "pursantaj", "kutuphane"].includes(kind)) throw new HakedisValidationError("Şablon geçersiz.");
      await db.prepare(`INSERT INTO hakedis_import_templates (id, organization_id, name, kind, mapping_json, created_by) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(organization_id, kind, name) DO UPDATE SET mapping_json = excluded.mapping_json, updated_at = CURRENT_TIMESTAMP`).bind(createId("hks"), orgId, name(), kind, mapping, userId).run();
      return { ok: true };
    }
    case "delete_import_template": await db.prepare("DELETE FROM hakedis_import_templates WHERE id = ? AND organization_id = ?").bind(cleanText(body.id, 80), orgId).run(); return { ok: true };
    case "save_view": {
      const filter = JSON.stringify(body.filter ?? {});
      if (filter.length > 2000) throw new HakedisValidationError("Görünüm geçersiz.");
      await db.prepare(`INSERT INTO hakedis_views (id, organization_id, user_id, name, filter_json) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(organization_id, user_id, name) DO UPDATE SET filter_json = excluded.filter_json`).bind(createId("hkv"), orgId, userId, name(), filter).run();
      return { ok: true };
    }
    case "delete_view": await db.prepare("DELETE FROM hakedis_views WHERE id = ? AND organization_id = ? AND user_id = ?").bind(cleanText(body.id, 80), orgId, userId).run(); return { ok: true };
    case "save_deduction_type": {
      const category = Object.hasOwn(DEDUCTION_CATEGORIES, String(body.category)) ? String(body.category) : "diger";
      await db.prepare(`INSERT INTO hakedis_deduction_types (id, organization_id, name, category, rate_mpct) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(organization_id, name) DO UPDATE SET category = excluded.category, rate_mpct = excluded.rate_mpct`).bind(createId("hky"), orgId, name(), category, body.rateMpct === null || body.rateMpct === undefined ? null : assertRateMpct(body.rateMpct, "Oran")).run();
      return { ok: true };
    }
    case "delete_deduction_type": await db.prepare("DELETE FROM hakedis_deduction_types WHERE id = ? AND organization_id = ?").bind(cleanText(body.id, 80), orgId).run(); return { ok: true };
    default: return null;
  }
}

/** Seçili sözleşmenin hareketleri; liste ekranı bunları istemez. */
export async function contractActivity(orgId: string, contractId: string) {
  const db = getDb(), many = <T>(sql: string, ...values: unknown[]) => db.prepare(sql).bind(...values).all<T>().then((r) => r.results);
  const [imports, receivables, payables, payments, history] = await Promise.all([
    many(`SELECT i.id, i.kind, i.file_name, i.added_count, i.changed_count, i.created_at, i.undone_at, i.report_id, u.full_name AS actor FROM hakedis_imports i LEFT JOIN users u ON u.id = i.created_by WHERE i.organization_id = ? AND i.contract_id = ? ORDER BY i.created_at DESC, i.id LIMIT 50`, orgId, contractId),
    many("SELECT id, source_type, source_id, description, currency, amount_cents, paid_cents, due_date, created_at FROM receivables WHERE organization_id = ? AND contract_id = ? ORDER BY created_at DESC", orgId, contractId),
    many("SELECT id, source_type, source_id, description, currency, amount_cents, paid_cents, due_date, created_at FROM hakedis_payables WHERE organization_id = ? AND contract_id = ? ORDER BY created_at DESC", orgId, contractId),
    many(`SELECT p.id, p.payable_id, p.amount_cents, p.method, p.paid_on, p.note, u.full_name AS actor, EXISTS (SELECT 1 FROM hakedis_payable_payments v WHERE v.organization_id = p.organization_id AND v.request_id = 'void:' || p.id) AS voided
      FROM hakedis_payable_payments p JOIN hakedis_payables k ON k.id = p.payable_id LEFT JOIN users u ON u.id = p.actor_id WHERE p.organization_id = ? AND k.contract_id = ? ORDER BY p.paid_on DESC, p.created_at DESC LIMIT 200`, orgId, contractId),
    many(`SELECT a.action, a.details, a.created_at, u.full_name AS actor FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id WHERE a.organization_id = ?
      AND ((a.entity_type = 'hakedis_contract' AND a.entity_id = ?) OR (a.entity_type = 'hakedis_report' AND a.entity_id IN (SELECT id FROM hakedis_reports WHERE contract_id = ?))) ORDER BY a.created_at DESC LIMIT 60`, orgId, contractId, contractId),
  ]);
  return { imports, receivables, payables, payments, history };
}
