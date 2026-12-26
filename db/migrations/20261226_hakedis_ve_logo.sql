-- Kurumsal logo, antet/banka alanları ve resmi Hak Ediş (Progress Payment) tabloları.
-- Mevcut migrasyonları değiştirmeden yalnızca yeni kolonlar ve tablolar eklenir.

ALTER TABLE organization_profiles ADD COLUMN logo_data_url TEXT;
ALTER TABLE organization_profiles ADD COLUMN logo_mime TEXT;
ALTER TABLE organization_profiles ADD COLUMN brand_color TEXT;
ALTER TABLE organization_profiles ADD COLUMN signatory_name TEXT;
ALTER TABLE organization_profiles ADD COLUMN signatory_title TEXT;
ALTER TABLE organization_profiles ADD COLUMN bank_name TEXT;
ALTER TABLE organization_profiles ADD COLUMN iban TEXT;

CREATE TABLE IF NOT EXISTS hakedis_contracts (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  contract_no TEXT NOT NULL,
  title TEXT NOT NULL,
  employer_name TEXT NOT NULL,
  employer_tax_no TEXT,
  contractor_name TEXT,
  contract_date TEXT,
  contract_amount_cents INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'TRY',
  default_vat_rate INTEGER NOT NULL DEFAULT 20,
  default_tevkifat_num INTEGER NOT NULL DEFAULT 4,
  default_retention_bps INTEGER NOT NULL DEFAULT 500,
  status TEXT NOT NULL CHECK (status IN ('aktif', 'tamamlandi', 'iptal')) DEFAULT 'aktif',
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS hakedis_boq_items (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  contract_id TEXT NOT NULL REFERENCES hakedis_contracts(id) ON DELETE CASCADE,
  poz_no TEXT NOT NULL,
  description TEXT NOT NULL,
  unit TEXT NOT NULL DEFAULT 'adet',
  contract_qty_milli INTEGER NOT NULL DEFAULT 0,
  unit_price_cents INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS hakedis_reports (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  contract_id TEXT NOT NULL REFERENCES hakedis_contracts(id) ON DELETE CASCADE,
  hakedis_no INTEGER NOT NULL,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('taslak', 'onay_bekliyor', 'onaylandi', 'reddedildi')) DEFAULT 'taslak',
  price_diff_cents INTEGER NOT NULL DEFAULT 0,
  advance_deduction_cents INTEGER NOT NULL DEFAULT 0,
  retention_bps INTEGER NOT NULL DEFAULT 0,
  penalty_deduction_cents INTEGER NOT NULL DEFAULT 0,
  vat_rate INTEGER NOT NULL DEFAULT 20,
  tevkifat_num INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  prepared_by TEXT REFERENCES users(id),
  submitted_by TEXT REFERENCES users(id),
  decided_by TEXT REFERENCES users(id),
  decision_note TEXT,
  decided_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (organization_id, contract_id, hakedis_no)
);

CREATE TABLE IF NOT EXISTS hakedis_measurements (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  report_id TEXT NOT NULL REFERENCES hakedis_reports(id) ON DELETE CASCADE,
  boq_item_id TEXT NOT NULL REFERENCES hakedis_boq_items(id) ON DELETE CASCADE,
  prev_qty_milli INTEGER NOT NULL DEFAULT 0,
  current_qty_milli INTEGER NOT NULL DEFAULT 0,
  cumulative_qty_milli INTEGER NOT NULL DEFAULT 0,
  unit_price_cents INTEGER NOT NULL DEFAULT 0,
  prev_amount_cents INTEGER NOT NULL DEFAULT 0,
  current_amount_cents INTEGER NOT NULL DEFAULT 0,
  cumulative_amount_cents INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  UNIQUE (report_id, boq_item_id)
);

CREATE INDEX IF NOT EXISTS idx_hakedis_contracts_org ON hakedis_contracts(organization_id, status);
CREATE INDEX IF NOT EXISTS idx_hakedis_boq_contract ON hakedis_boq_items(organization_id, contract_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_hakedis_reports_org ON hakedis_reports(organization_id, contract_id, hakedis_no);
CREATE INDEX IF NOT EXISTS idx_hakedis_measurements_report ON hakedis_measurements(organization_id, report_id);
