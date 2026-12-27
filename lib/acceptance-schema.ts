// 27.12.2026 kabul düzeltmeleri paketinin veri tabanı eklemeleri. Var olan hiçbir tablo veya sütun değiştirilmez.
// SQLite/D1 "ADD COLUMN IF NOT EXISTS" desteklemediği için sütunlar çalışma zamanında, tablolar hem burada
// hem db/migrations/20261227_kabul_duzeltmeleri.sql dosyasında tekrar çalıştırılabilir biçimde kurulur.

export const acceptanceTables = [
  // Hak edişi düzenleyen herkes: onayda görevler ayrılığı bu listeye göre denetlenir.
  `CREATE TABLE IF NOT EXISTS hakedis_report_editors (
    report_id TEXT NOT NULL REFERENCES hakedis_reports(id) ON DELETE CASCADE,
    organization_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    last_edited_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (report_id, user_id)
  )`,
  // Onaylanan hak ediş ve teminat iadesi alacakları. Aynı kaynaktan ikinci alacak oluşamaz.
  `CREATE TABLE IF NOT EXISTS receivables (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    source_type TEXT NOT NULL CHECK (source_type IN ('hakedis', 'hakedis_teminat')),
    source_id TEXT NOT NULL,
    contract_id TEXT,
    debtor_name TEXT NOT NULL,
    description TEXT NOT NULL,
    currency TEXT NOT NULL DEFAULT 'TRY',
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    paid_cents INTEGER NOT NULL DEFAULT 0 CHECK (paid_cents >= 0),
    due_date TEXT,
    created_by TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (organization_id, source_type, source_id)
  )`,
  `CREATE TABLE IF NOT EXISTS receivable_payments (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL,
    receivable_id TEXT NOT NULL REFERENCES receivables(id) ON DELETE CASCADE,
    amount_cents INTEGER NOT NULL CHECK (amount_cents <> 0),
    method TEXT NOT NULL,
    paid_on TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    request_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (organization_id, request_id)
  )`,
  // IBAN değişikliği ikinci yöneticinin onayına kadar burada bekler.
  `CREATE TABLE IF NOT EXISTS iban_change_requests (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    previous_iban TEXT,
    new_iban TEXT,
    previous_bank_name TEXT,
    new_bank_name TEXT,
    note TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('bekliyor', 'onaylandi', 'reddedildi', 'iptal')) DEFAULT 'bekliyor',
    requested_by TEXT NOT NULL,
    decided_by TEXT,
    decided_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_iban_change_one_pending ON iban_change_requests(organization_id) WHERE status = 'bekliyor'",
  // Vergi oranı ve sınır ayarları: değeri, kaynağı ve geçerlilik tarihini firma girer.
  `CREATE TABLE IF NOT EXISTS tax_settings (
    organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('damga', 'stopaj', 'tevkifat_alt_sinir')),
    effective_from TEXT NOT NULL,
    value INTEGER NOT NULL CHECK (value >= 0),
    source TEXT NOT NULL,
    updated_by TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (organization_id, kind, effective_from)
  )`,
  // İş numarası sayacı: firma ve yıl başına bir satır (İŞ-2026-0001).
  `CREATE TABLE IF NOT EXISTS service_counters (
    organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    year TEXT NOT NULL,
    last_value INTEGER NOT NULL,
    PRIMARY KEY (organization_id, year)
  )`,
  // Firmanın saha ekibine verdiği ek yetkiler. Kayıt yoksa iki yetki de kapalıdır.
  `CREATE TABLE IF NOT EXISTS service_settings (
    organization_id TEXT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
    staff_payments INTEGER NOT NULL DEFAULT 0,
    staff_reserve INTEGER NOT NULL DEFAULT 0,
    updated_by TEXT,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  // Bakım planının açtığı işler: aynı plan aynı vade için ikinci iş açamaz.
  `CREATE TABLE IF NOT EXISTS maintenance_jobs (
    plan_id TEXT NOT NULL,
    due_date TEXT NOT NULL,
    organization_id TEXT NOT NULL,
    job_id TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (plan_id, due_date)
  )`,
  // Müşterinin teklif onayında kendiliğinden aldığı takip bağlantısı; elle üretilenden bağımsız çalışır.
  `CREATE TABLE IF NOT EXISTS service_customer_links (
    code_hash TEXT PRIMARY KEY,
    job_id TEXT NOT NULL,
    organization_id TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  "CREATE INDEX IF NOT EXISTS idx_service_customer_links_job ON service_customer_links(job_id)",
  "CREATE INDEX IF NOT EXISTS idx_maintenance_jobs_job ON maintenance_jobs(job_id)",
  "CREATE INDEX IF NOT EXISTS idx_receivables_org ON receivables(organization_id, due_date)",
  "CREATE INDEX IF NOT EXISTS idx_receivable_payments ON receivable_payments(receivable_id)",
] as const;

export const acceptanceColumns: readonly (readonly [string, readonly (readonly [string, string])[]])[] = [
  ["hakedis_contracts", [
    ["employer_type", "TEXT NOT NULL DEFAULT 'ozel'"],
    ["contract_kind", "TEXT NOT NULL DEFAULT 'birim_fiyat'"],
    ["advance_total_cents", "INTEGER"],
    ["payment_terms_days", "INTEGER"],
    ["apply_stamp_tax", "INTEGER NOT NULL DEFAULT 0"],
    ["apply_withholding", "INTEGER NOT NULL DEFAULT 0"],
  ]],
  ["hakedis_reports", [
    ["edit_token", "TEXT"],
    ["version", "INTEGER NOT NULL DEFAULT 1"],
    ["stamp_rate_mpct", "INTEGER NOT NULL DEFAULT 0"],
    ["withholding_rate_mpct", "INTEGER NOT NULL DEFAULT 0"],
    ["tax_source", "TEXT"],
    ["overrun_reason", "TEXT"],
    ["overrun_approved_by", "TEXT"],
    ["overrun_approved_at", "TEXT"],
  ]],
  ["service_jobs", [
    ["customer_id", "TEXT"],
    ["vat_mode", "TEXT"],
    ["vat_rate", "INTEGER"],
    ["quote_valid_until", "TEXT"],
    ["reject_reason", "TEXT"],
    ["rejected_by", "TEXT"],
    ["rejected_at", "TEXT"],
    ["maintenance_plan_id", "TEXT"],
    ["maintenance_due", "TEXT"],
    ["channel", "TEXT"],
    ["completed_at", "TEXT"],
  ]],
  // total_cents müşterinin ödeyeceği KDV dahil tutardır; net ve KDV ayrı saklanır.
  ["service_quote_versions", [
    ["vat_mode", "TEXT"],
    ["vat_rate", "INTEGER"],
    ["net_cents", "INTEGER"],
    ["vat_cents", "INTEGER"],
    ["valid_until", "TEXT"],
  ]],
  ["service_approvals", [["rejected_at", "TEXT"]]],
  ["service_parts", [["unit", "TEXT NOT NULL DEFAULT 'adet'"]]],
  ["assets", [["customer_id", "TEXT"]]],
  ["customers", [["tax_number", "TEXT"], ["tax_office", "TEXT"]]],
  ["maintenance_plans", [["lead_days", "INTEGER NOT NULL DEFAULT 7"], ["assigned_user_id", "TEXT"]]],
  // Boş: birimden anlaşılır. 1/0: yönetici saha ekibi seçimini elle yapmıştır.
  ["organization_member_access", [["field_staff", "INTEGER"]]],
] as const;
