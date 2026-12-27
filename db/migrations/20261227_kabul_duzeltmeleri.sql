-- 27.12.2026 kabul düzeltmeleri: hak ediş düzenleyenleri, alacaklar, IBAN değişiklik onayı,
-- vergi ayarları ve bakım planından açılan işler. Yalnız yeni tablo ve indeks eklenir;
-- dosya tekrar tekrar güvenle çalıştırılabilir. Mevcut tablolara eklenen sütunlar, SQLite/D1
-- "ADD COLUMN IF NOT EXISTS" desteklemediği için çalışma zamanında lib/db.ts ve lib/service.ts
-- içinde eklenir (liste: lib/acceptance-schema.ts).

CREATE TABLE IF NOT EXISTS hakedis_report_editors (
  report_id TEXT NOT NULL REFERENCES hakedis_reports(id) ON DELETE CASCADE,
  organization_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  last_edited_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (report_id, user_id)
);

CREATE TABLE IF NOT EXISTS receivables (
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
);

CREATE TABLE IF NOT EXISTS receivable_payments (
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
);

CREATE TABLE IF NOT EXISTS iban_change_requests (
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
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_iban_change_one_pending ON iban_change_requests(organization_id) WHERE status = 'bekliyor';

CREATE TABLE IF NOT EXISTS tax_settings (
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('damga', 'stopaj', 'tevkifat_alt_sinir')),
  effective_from TEXT NOT NULL,
  value INTEGER NOT NULL CHECK (value >= 0),
  source TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (organization_id, kind, effective_from)
);

CREATE TABLE IF NOT EXISTS maintenance_jobs (
  plan_id TEXT NOT NULL,
  due_date TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (plan_id, due_date)
);

CREATE TABLE IF NOT EXISTS service_customer_tracking (
  job_id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  code_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_receivables_org ON receivables(organization_id, due_date);

CREATE INDEX IF NOT EXISTS idx_receivable_payments ON receivable_payments(receivable_id);

CREATE INDEX IF NOT EXISTS idx_maintenance_jobs_job ON maintenance_jobs(job_id);
