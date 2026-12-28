// Hak ediş merkezi şeması; tablolar db/migrations/20261228_hakedis_merkezi.sql ile aynıdır. Paket değişirse sürüm artırılır.
export const HAKEDIS_PACKAGE_VERSION = "2026-12-28-v1";

export const hakedisCenterTables = [
  `CREATE TABLE IF NOT EXISTS hakedis_takeoffs (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  report_id TEXT NOT NULL REFERENCES hakedis_reports(id) ON DELETE CASCADE,
  boq_item_id TEXT NOT NULL REFERENCES hakedis_boq_items(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  place TEXT NOT NULL DEFAULT '',
  doc_no TEXT NOT NULL DEFAULT '',
  measured_on TEXT,
  count_milli INTEGER,
  width_milli INTEGER,
  length_milli INTEGER,
  height_milli INTEGER,
  is_minus INTEGER NOT NULL DEFAULT 0,
  qty_milli INTEGER NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS hakedis_deductions (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  report_id TEXT NOT NULL REFERENCES hakedis_reports(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'diger',
  rate_mpct INTEGER,
  amount_cents INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT ''
)`,
  `CREATE TABLE IF NOT EXISTS hakedis_deduction_types (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'diger',
  rate_mpct INTEGER,
  UNIQUE (organization_id, name)
)`,
  `CREATE TABLE IF NOT EXISTS hakedis_changes (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  contract_id TEXT NOT NULL REFERENCES hakedis_contracts(id) ON DELETE CASCADE,
  change_date TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  extra_days INTEGER NOT NULL DEFAULT 0,
  reason TEXT NOT NULL,
  document_ref TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('bekliyor', 'onaylandi', 'reddedildi')) DEFAULT 'bekliyor',
  created_by TEXT NOT NULL,
  decided_by TEXT,
  decided_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
  `CREATE TABLE IF NOT EXISTS hakedis_imports (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  contract_id TEXT REFERENCES hakedis_contracts(id) ON DELETE CASCADE,
  report_id TEXT,
  kind TEXT NOT NULL,
  file_name TEXT NOT NULL,
  added_count INTEGER NOT NULL DEFAULT 0,
  changed_count INTEGER NOT NULL DEFAULT 0,
  undo_json TEXT NOT NULL DEFAULT '[]',
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  undone_by TEXT,
  undone_at TEXT
)`,
  `CREATE TABLE IF NOT EXISTS hakedis_import_templates (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  mapping_json TEXT NOT NULL,
  created_by TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (organization_id, kind, name)
)`,
  `CREATE TABLE IF NOT EXISTS hakedis_library (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  poz_key TEXT NOT NULL,
  poz_no TEXT NOT NULL,
  description TEXT NOT NULL,
  unit TEXT NOT NULL,
  section TEXT NOT NULL DEFAULT '',
  unit_price_cents INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (organization_id, poz_key)
)`,
  `CREATE TABLE IF NOT EXISTS hakedis_views (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  filter_json TEXT NOT NULL,
  UNIQUE (organization_id, user_id, name)
)`,
  `CREATE TABLE IF NOT EXISTS hakedis_payables (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  source_type TEXT NOT NULL CHECK (source_type IN ('hakedis', 'hakedis_teminat')),
  source_id TEXT NOT NULL,
  contract_id TEXT NOT NULL,
  creditor_name TEXT NOT NULL,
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
  `CREATE TABLE IF NOT EXISTS hakedis_payable_payments (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  payable_id TEXT NOT NULL REFERENCES hakedis_payables(id) ON DELETE CASCADE,
  amount_cents INTEGER NOT NULL CHECK (amount_cents <> 0),
  method TEXT NOT NULL,
  paid_on TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  request_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (organization_id, request_id)
)`,
  "CREATE INDEX IF NOT EXISTS idx_hakedis_takeoffs_report ON hakedis_takeoffs(report_id, sort_order)",
  "CREATE INDEX IF NOT EXISTS idx_hakedis_deductions_report ON hakedis_deductions(report_id, sort_order)",
  "CREATE INDEX IF NOT EXISTS idx_hakedis_changes_contract ON hakedis_changes(organization_id, contract_id)",
  "CREATE INDEX IF NOT EXISTS idx_hakedis_imports_contract ON hakedis_imports(organization_id, contract_id, created_at)",
  "CREATE INDEX IF NOT EXISTS idx_hakedis_payables_org ON hakedis_payables(organization_id, contract_id)",
] as const;

/** Eski kayıtlarda boş kalan sütunlar eski davranışı korur: tür boşsa sözleşme yapım işidir, taraf alacaklıdır. */
export const hakedisCenterColumns: readonly (readonly [string, readonly (readonly [string, string])[]])[] = [
  ["hakedis_contracts", [
    ["contract_type", "TEXT"],
    ["party_role", "TEXT NOT NULL DEFAULT 'alacakli'"],
    ["contractor_tax_no", "TEXT"],
    ["parent_contract_id", "TEXT"],
    ["end_date", "TEXT"],
    ["boq_version", "INTEGER NOT NULL DEFAULT 0"],
  ]],
  ["hakedis_boq_items", [
    ["section", "TEXT NOT NULL DEFAULT ''"],
    ["line_kind", "TEXT NOT NULL DEFAULT 'birim'"],
  ]],
  ["hakedis_reports", [
    ["report_kind", "TEXT NOT NULL DEFAULT 'ara'"],
    ["price_diff_json", "TEXT"],
    ["extra_deductions_cents", "INTEGER NOT NULL DEFAULT 0"],
    ["contract_amount_snapshot", "INTEGER"],
  ]],
] as const;
