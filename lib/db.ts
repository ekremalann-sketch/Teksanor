import { ensureServiceColumns, initializeService } from "./service";
import { requestSafeInitializer } from "./request-safe-initializer";
import { acceptanceColumns, acceptanceTables } from "./acceptance-schema";
import { HAKEDIS_PACKAGE_VERSION, hakedisCenterColumns, hakedisCenterTables } from "./hakedis-schema";
import { env } from "cloudflare:workers";

type Statement = {
  bind: (...values: unknown[]) => Statement;
  first: <T = Record<string, unknown>>() => Promise<T | null>;
  all: <T = Record<string, unknown>>() => Promise<{ results: T[] }>;
  run: () => Promise<{ success: boolean; meta?: Record<string, unknown> }>;
};

export type Database = {
  exec: (sql: string) => Promise<unknown>;
  prepare: (sql: string) => Statement;
  batch: (statements: Statement[]) => Promise<{ success: boolean; meta?: Record<string, unknown>; results?: Record<string, unknown>[] }[]>;
};

export function getDb(): Database {
  const database = (env as unknown as { DB?: Database }).DB;
  if (!database) throw new Error("Veri tabanı bağlantısı hazır değil.");
  return database;
}

const schemaStatements = [
`CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL,
    name TEXT NOT NULL,
    code TEXT,
    department TEXT NOT NULL,
    owner_name TEXT,
    status TEXT NOT NULL CHECK (status IN ('planning', 'active', 'on_hold', 'completed')) DEFAULT 'planning',
    priority TEXT NOT NULL CHECK (priority IN ('low', 'normal', 'high', 'critical')) DEFAULT 'normal',
    start_date TEXT,
    target_date TEXT,
    budget REAL NOT NULL DEFAULT 0,
    progress INTEGER NOT NULL DEFAULT 0,
    description TEXT,
    created_by TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
`CREATE TABLE IF NOT EXISTS app_metadata (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
`CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT,
  email TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'user')) DEFAULT 'user',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
`CREATE TABLE IF NOT EXISTS organizations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('business', 'personal')) DEFAULT 'business',
  plan TEXT NOT NULL DEFAULT 'trial',
  subscription_status TEXT NOT NULL CHECK (subscription_status IN ('trialing', 'active', 'past_due', 'canceled')) DEFAULT 'trialing',
  trial_ends_at TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
`CREATE TABLE IF NOT EXISTS organization_profiles (
  organization_id TEXT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  legal_name TEXT,
  tax_office TEXT,
  tax_number TEXT,
  mersis_number TEXT,
  trade_registry_number TEXT,
  sector TEXT,
  phone TEXT,
  email TEXT,
  website TEXT,
  address TEXT,
  about TEXT,
  updated_by TEXT REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
`CREATE TABLE IF NOT EXISTS organization_members (
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'member')) DEFAULT 'member',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (organization_id, user_id)
)`,
`CREATE TABLE IF NOT EXISTS organization_member_access (
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  job_role TEXT NOT NULL DEFAULT 'employee',
  department TEXT,
  access_profile TEXT NOT NULL DEFAULT 'employee',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (organization_id, user_id)
)`,
`CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
`CREATE TABLE IF NOT EXISTS auth_attempts (
  id TEXT PRIMARY KEY,
  fingerprint_hash TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('login', 'register')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
`CREATE TABLE IF NOT EXISTS user_security (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  email_verified_at TEXT,
  mfa_enabled INTEGER NOT NULL DEFAULT 0,
  totp_secret TEXT,
  mfa_setup_secret TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
`CREATE TABLE IF NOT EXISTS mfa_challenges (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
`CREATE TABLE IF NOT EXISTS period_summaries (
  id TEXT PRIMARY KEY,
  period TEXT NOT NULL UNIQUE,
  total_limit REAL NOT NULL DEFAULT 0,
  total_debt REAL NOT NULL DEFAULT 0,
  restructuring REAL NOT NULL DEFAULT 0,
  monthly_payment REAL NOT NULL DEFAULT 0,
  next_installment REAL NOT NULL DEFAULT 0,
  overdraft_debt REAL NOT NULL DEFAULT 0,
  overdraft_limit REAL NOT NULL DEFAULT 0,
  minimum_payment REAL NOT NULL DEFAULT 0,
  expense_total REAL NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0
)`,
`CREATE TABLE IF NOT EXISTS organization_period_summaries (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  period TEXT NOT NULL,
  total_limit REAL NOT NULL DEFAULT 0,
  total_debt REAL NOT NULL DEFAULT 0,
  restructuring REAL NOT NULL DEFAULT 0,
  monthly_payment REAL NOT NULL DEFAULT 0,
  next_installment REAL NOT NULL DEFAULT 0,
  overdraft_debt REAL NOT NULL DEFAULT 0,
  overdraft_limit REAL NOT NULL DEFAULT 0,
  minimum_payment REAL NOT NULL DEFAULT 0,
  expense_total REAL NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  UNIQUE (organization_id, period)
)`,
`CREATE TABLE IF NOT EXISTS payment_records (
  id TEXT PRIMARY KEY,
  period TEXT NOT NULL,
  owner_name TEXT NOT NULL,
  bank_name TEXT NOT NULL,
  account_name TEXT NOT NULL,
  total_limit REAL NOT NULL DEFAULT 0,
  total_debt REAL NOT NULL DEFAULT 0,
  restructuring REAL NOT NULL DEFAULT 0,
  monthly_payment REAL NOT NULL DEFAULT 0,
  next_installment REAL NOT NULL DEFAULT 0,
  overdraft_debt REAL NOT NULL DEFAULT 0,
  overdraft_limit REAL NOT NULL DEFAULT 0,
  interest_rate REAL NOT NULL DEFAULT 0,
  interest_debt REAL NOT NULL DEFAULT 0,
  minimum_payment REAL NOT NULL DEFAULT 0,
  paid_amount REAL NOT NULL DEFAULT 0,
  payment_status TEXT NOT NULL CHECK (payment_status IN ('planned', 'partial', 'paid', 'overdue')) DEFAULT 'planned',
  paid_at TEXT,
  missing_fields TEXT NOT NULL DEFAULT '[]',
  due_date TEXT,
  important_note TEXT,
  workflow_status TEXT NOT NULL CHECK (workflow_status IN ('draft', 'submitted', 'approved')) DEFAULT 'draft',
  created_by TEXT REFERENCES users(id),
  updated_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
`CREATE TABLE IF NOT EXISTS expenses (
  id TEXT PRIMARY KEY,
  period TEXT NOT NULL,
  owner_name TEXT NOT NULL,
  category TEXT NOT NULL,
  description TEXT NOT NULL,
  amount REAL NOT NULL DEFAULT 0,
  due_date TEXT,
  payment_status TEXT NOT NULL DEFAULT 'planned',
  workflow_status TEXT NOT NULL CHECK (workflow_status IN ('draft', 'submitted', 'approved')) DEFAULT 'draft',
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
`CREATE TABLE IF NOT EXISTS cash_balances (
  id TEXT PRIMARY KEY,
  account_name TEXT NOT NULL,
  currency TEXT NOT NULL,
  amount REAL NOT NULL DEFAULT 0,
  manual_rate REAL,
  note TEXT,
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
`CREATE TABLE IF NOT EXISTS manual_debts (
  id TEXT PRIMARY KEY,
  lender_name TEXT NOT NULL,
  debt_type TEXT NOT NULL DEFAULT 'cash',
  currency TEXT NOT NULL,
  amount REAL NOT NULL DEFAULT 0,
  manual_rate REAL,
  due_date TEXT,
  note TEXT,
  status TEXT NOT NULL CHECK (status IN ('open', 'paid')) DEFAULT 'open',
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
`CREATE TABLE IF NOT EXISTS reference_rates (
  code TEXT PRIMARY KEY,
  rate_try REAL NOT NULL DEFAULT 0,
  updated_by TEXT REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
`CREATE TABLE IF NOT EXISTS organization_reference_rates (
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  rate_try REAL NOT NULL DEFAULT 0,
  updated_by TEXT REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (organization_id, code)
)`,
`CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  organization_id TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  object_key TEXT NOT NULL UNIQUE,
  file_name TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  record_type TEXT,
  record_id TEXT,
  uploaded_by TEXT NOT NULL REFERENCES users(id),
  scan_status TEXT NOT NULL DEFAULT 'policy_checked',
  scan_details TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
`CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id),
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  details TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
`CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT,
  department TEXT NOT NULL,
  assignee_name TEXT,
  status TEXT NOT NULL CHECK (status IN ('open', 'in_progress', 'done', 'cancelled')) DEFAULT 'open',
  priority TEXT NOT NULL CHECK (priority IN ('low', 'normal', 'high', 'critical')) DEFAULT 'normal',
  due_date TEXT,
  completed_at TEXT,
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
`CREATE TABLE IF NOT EXISTS assets (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  asset_code TEXT NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Ekipman',
  brand TEXT,
  model TEXT,
  serial_number TEXT,
  location TEXT,
  status TEXT NOT NULL CHECK (status IN ('active', 'maintenance', 'inactive', 'retired')) DEFAULT 'active',
  responsible_name TEXT,
  purchase_date TEXT,
  warranty_end TEXT,
  notes TEXT,
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (organization_id, asset_code)
)`,
`CREATE TABLE IF NOT EXISTS maintenance_plans (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  frequency_type TEXT NOT NULL CHECK (frequency_type IN ('day', 'week', 'month', 'year', 'usage')) DEFAULT 'month',
  frequency_value INTEGER NOT NULL DEFAULT 1,
  next_due_date TEXT,
  assigned_to TEXT,
  checklist_text TEXT,
  status TEXT NOT NULL CHECK (status IN ('active', 'paused', 'completed')) DEFAULT 'active',
  last_completed_at TEXT,
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
`CREATE TABLE IF NOT EXISTS asset_types (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  default_frequency_type TEXT CHECK (default_frequency_type IN ('day', 'week', 'month', 'year')),
  default_frequency_value INTEGER,
  checklist_text TEXT,
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (organization_id, name)
)`,
`CREATE INDEX IF NOT EXISTS assets_org_status_idx ON assets (organization_id, status)`,
`CREATE INDEX IF NOT EXISTS maintenance_org_due_idx ON maintenance_plans (organization_id, next_due_date, status)`,
`CREATE TABLE IF NOT EXISTS work_orders (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  order_number TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  customer_name TEXT,
  location TEXT,
  department TEXT NOT NULL DEFAULT 'Operasyon yönetimi',
  order_type TEXT NOT NULL CHECK (order_type IN ('maintenance', 'repair', 'installation', 'inspection', 'other')) DEFAULT 'other',
  status TEXT NOT NULL CHECK (status IN ('open', 'assigned', 'in_progress', 'completed', 'cancelled')) DEFAULT 'open',
  priority TEXT NOT NULL CHECK (priority IN ('low', 'normal', 'high', 'critical')) DEFAULT 'normal',
  assigned_to TEXT,
  scheduled_date TEXT,
  completed_date TEXT,
  estimated_hours REAL DEFAULT 0,
  actual_hours REAL DEFAULT 0,
  notes TEXT,
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
`CREATE TABLE IF NOT EXISTS field_visits (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  visit_number TEXT NOT NULL,
  work_order_id TEXT REFERENCES work_orders(id),
  visitor_name TEXT NOT NULL,
  customer_name TEXT,
  location TEXT NOT NULL,
  visit_date TEXT NOT NULL,
  visit_type TEXT NOT NULL CHECK (visit_type IN ('inspection', 'installation', 'maintenance', 'support', 'audit', 'other')) DEFAULT 'other',
  status TEXT NOT NULL CHECK (status IN ('planned', 'completed', 'cancelled')) DEFAULT 'planned',
  duration_hours REAL DEFAULT 0,
  findings TEXT,
  actions_taken TEXT,
  next_visit_date TEXT,
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
`CREATE TABLE IF NOT EXISTS procurement_requests (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  request_number TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  department TEXT NOT NULL,
  requested_by TEXT,
  supplier_name TEXT,
  quantity REAL NOT NULL DEFAULT 1,
  unit TEXT DEFAULT 'adet',
  unit_price REAL DEFAULT 0,
  total_price REAL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'TRY',
  status TEXT NOT NULL CHECK (status IN ('draft', 'pending', 'approved', 'ordered', 'delivered', 'cancelled')) DEFAULT 'draft',
  priority TEXT NOT NULL CHECK (priority IN ('low', 'normal', 'high', 'critical')) DEFAULT 'normal',
  required_date TEXT,
  order_date TEXT,
  delivery_date TEXT,
  notes TEXT,
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
`CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  company_name TEXT,
  email TEXT,
  phone TEXT,
  address TEXT,
  sector TEXT,
  status TEXT NOT NULL CHECK (status IN ('lead', 'prospect', 'active', 'inactive')) DEFAULT 'lead',
  total_value REAL DEFAULT 0,
  notes TEXT,
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
`CREATE TABLE IF NOT EXISTS customer_interactions (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  interaction_type TEXT NOT NULL CHECK (interaction_type IN ('call', 'email', 'meeting', 'visit', 'proposal', 'other')) DEFAULT 'other',
  summary TEXT NOT NULL,
  outcome TEXT,
  interaction_date TEXT NOT NULL,
  next_action TEXT,
  next_action_date TEXT,
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
`CREATE TABLE IF NOT EXISTS employees (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL,
  title TEXT,
  department TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  start_date TEXT,
  status TEXT NOT NULL CHECK (status IN ('active', 'on_leave', 'inactive')) DEFAULT 'active',
  employment_type TEXT NOT NULL CHECK (employment_type IN ('full_time', 'part_time', 'contractor', 'intern')) DEFAULT 'full_time',
  notes TEXT,
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
`CREATE TABLE IF NOT EXISTS risks (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT,
  department TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('financial', 'operational', 'legal', 'technical', 'hr', 'other')) DEFAULT 'other',
  likelihood TEXT NOT NULL CHECK (likelihood IN ('low', 'medium', 'high')) DEFAULT 'medium',
  impact TEXT NOT NULL CHECK (impact IN ('low', 'medium', 'high', 'critical')) DEFAULT 'medium',
  status TEXT NOT NULL CHECK (status IN ('identified', 'mitigating', 'resolved', 'accepted')) DEFAULT 'identified',
  owner_name TEXT,
  mitigation_plan TEXT,
  review_date TEXT,
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
`CREATE TABLE IF NOT EXISTS automation_rules (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  trigger_type TEXT NOT NULL CHECK (trigger_type IN ('schedule', 'threshold', 'status_change', 'manual')) DEFAULT 'manual',
  trigger_config TEXT,
  action_type TEXT NOT NULL CHECK (action_type IN ('notify', 'create_task', 'create_report', 'flag_record')) DEFAULT 'notify',
  action_config TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  last_run_at TEXT,
  run_count INTEGER NOT NULL DEFAULT 0,
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
`CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id),
  title TEXT NOT NULL,
  body TEXT,
  type TEXT NOT NULL CHECK (type IN ('info', 'warning', 'error', 'success')) DEFAULT 'info',
  entity_type TEXT,
  entity_id TEXT,
  is_read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
`CREATE TABLE IF NOT EXISTS agent_chats (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  agent_name TEXT NOT NULL,
  user_id TEXT REFERENCES users(id),
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')) DEFAULT 'user',
  content TEXT NOT NULL,
  context_snapshot TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
"CREATE INDEX IF NOT EXISTS idx_tasks_org ON tasks(organization_id, status)",
"CREATE INDEX IF NOT EXISTS idx_work_orders_org ON work_orders(organization_id, status)",
"CREATE INDEX IF NOT EXISTS idx_field_visits_org ON field_visits(organization_id, visit_date)",
"CREATE INDEX IF NOT EXISTS idx_procurement_org ON procurement_requests(organization_id, status)",
"CREATE INDEX IF NOT EXISTS idx_customers_org ON customers(organization_id, status)",
"CREATE INDEX IF NOT EXISTS idx_employees_org ON employees(organization_id, status)",
"CREATE INDEX IF NOT EXISTS idx_risks_org ON risks(organization_id, status)",
"CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(organization_id, user_id, is_read)",
"CREATE INDEX IF NOT EXISTS idx_agent_chats_org ON agent_chats(organization_id, agent_name)",
"CREATE INDEX IF NOT EXISTS idx_payment_period ON payment_records(period)",
"CREATE INDEX IF NOT EXISTS idx_payment_status ON payment_records(workflow_status)",
`CREATE TABLE IF NOT EXISTS session_activity (token_hash TEXT PRIMARY KEY REFERENCES sessions(token_hash) ON DELETE CASCADE, last_seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
`CREATE TABLE IF NOT EXISTS privacy_notice_receipts (user_id TEXT NOT NULL REFERENCES users(id), notice_version TEXT NOT NULL, acknowledged_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(user_id,notice_version))`,
`CREATE TABLE IF NOT EXISTS read_audits (audit_key TEXT PRIMARY KEY, user_id TEXT NOT NULL, organization_id TEXT NOT NULL, resource TEXT NOT NULL, hour TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
"CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)",
"CREATE INDEX IF NOT EXISTS idx_auth_attempts_window ON auth_attempts(fingerprint_hash, action, created_at)",
"CREATE INDEX IF NOT EXISTS idx_manual_debt_status ON manual_debts(status)",
"CREATE INDEX IF NOT EXISTS idx_members_user ON organization_members(user_id)",
"CREATE INDEX IF NOT EXISTS idx_member_access_profile ON organization_member_access(organization_id, access_profile)",
] as const;

// Kimlik mevcut kurulumlarla uyumluluk için değişmez; yeni kurulumda görünen ad "Teksanor Yönetim" olur.
export const DEFAULT_ORGANIZATION_ID = "org_alan_group";

const CURRENT_SCHEMA_VERSION = "2026-10-11-mfa-recovery-v5";
const ensureDatabaseSchema = requestSafeInitializer(checkSchemaVersion);
// An additive feature must not rerun legacy data-copy/bootstrap operations.
const ensureAssetTypes = requestSafeInitializer(async (database: Database) => {
  const definition = schemaStatements.find((s) => s.startsWith("CREATE TABLE IF NOT EXISTS asset_types"))!;
  await database.prepare(definition).run();
});

const hakedisSchemaStatements = [
  `CREATE TABLE IF NOT EXISTS hakedis_contracts (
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
  )`,
  `CREATE TABLE IF NOT EXISTS hakedis_boq_items (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    contract_id TEXT NOT NULL REFERENCES hakedis_contracts(id) ON DELETE CASCADE,
    poz_no TEXT NOT NULL,
    description TEXT NOT NULL,
    unit TEXT NOT NULL DEFAULT 'adet',
    contract_qty_milli INTEGER NOT NULL DEFAULT 0,
    unit_price_cents INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS hakedis_reports (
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
  )`,
  `CREATE TABLE IF NOT EXISTS hakedis_measurements (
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
  )`,
  "CREATE INDEX IF NOT EXISTS idx_hakedis_contracts_org ON hakedis_contracts(organization_id, status)",
  "CREATE INDEX IF NOT EXISTS idx_hakedis_boq_contract ON hakedis_boq_items(organization_id, contract_id, sort_order)",
  "CREATE INDEX IF NOT EXISTS idx_hakedis_reports_org ON hakedis_reports(organization_id, contract_id, hakedis_no)",
  "CREATE INDEX IF NOT EXISTS idx_hakedis_measurements_report ON hakedis_measurements(organization_id, report_id)",
] as const;

const brandingColumns = [
  "logo_data_url",
  "logo_mime",
  "brand_color",
  "signatory_name",
  "signatory_title",
  "bank_name",
  "iban",
] as const;

/**
 * Eksik sütunları ekler. İki sunucu örneği ilk açılışta aynı sütunu aynı anda eklemeye çalışabilir;
 * geride kalan "duplicate column name" alır. Sütun zaten istenen hâlde olduğundan bu hata güvenle geçilir.
 */
export async function addMissingColumns(database: Database, table: string, columns: readonly (readonly [string, string])[]) {
  const found = (await database.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>()).results.map((c) => c.name);
  if (!found.length) return;
  for (const [name, definition] of columns) {
    if (found.includes(name)) continue;
    try {
      await database.prepare(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`).run();
    } catch (error) {
      if (!/duplicate column/i.test(String(error))) throw error;
    }
  }
}

const ensureHakedisAndBranding = requestSafeInitializer(async (database: Database) => {
  await addMissingColumns(database, "organization_profiles", brandingColumns.map((name) => [name, "TEXT"] as const));
  for (const statement of hakedisSchemaStatements) {
    await database.prepare(statement).run();
  }
});

// Paket içeriği değişirse sürüm artırılır; aksi hâlde yeni tablo veya sütun kurulmaz.
const ACCEPTANCE_PACKAGE_VERSION = "2026-12-27-v2";
// 27.12.2026 paketi: yalnız eklemeli. Tablolar db/migrations/20261227_kabul_duzeltmeleri.sql ile aynıdır.
const ensureAcceptancePackage = requestSafeInitializer(async (database: Database) => {
  // İstek başına sorgu sınırı var: kurulum bir kez yapılır, sonraki açılışlar tek sorguyla geçer.
  const done = await database.prepare("SELECT 1 AS ok FROM app_metadata WHERE key = 'acceptance_package' AND value = ?").bind(ACCEPTANCE_PACKAGE_VERSION).first();
  if (done) return;
  // Eski kurulumlarda servis tabloları ilk servis isteğinde kuruluyordu; sütun eklenmeden önce hazır olmalı.
  await ensureServiceColumns(database);
  await database.batch(acceptanceTables.map((statement) => database.prepare(statement)));
  for (const [table, columns] of acceptanceColumns) await addMissingColumns(database, table, columns);
  await database.prepare(`INSERT INTO app_metadata (key, value, updated_at) VALUES ('acceptance_package', ?, CURRENT_TIMESTAMP)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).bind(ACCEPTANCE_PACKAGE_VERSION).run();
});

const ensureHakedisCenter = requestSafeInitializer(async (database: Database) => {
  const done = await database.prepare("SELECT 1 AS ok FROM app_metadata WHERE key = 'hakedis_center' AND value = ?").bind(HAKEDIS_PACKAGE_VERSION).first();
  if (done) return;
  await database.batch(hakedisCenterTables.map((statement) => database.prepare(statement)));
  for (const [table, columns] of hakedisCenterColumns) await addMissingColumns(database, table, columns);
  await database.prepare(`INSERT INTO app_metadata (key, value, updated_at) VALUES ('hakedis_center', ?, CURRENT_TIMESTAMP)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).bind(HAKEDIS_PACKAGE_VERSION).run();
});

export async function ensureSchema() {
  const database = getDb();
  await ensureDatabaseSchema(database);
  await ensureAssetTypes(database);
  await ensureHakedisAndBranding(database);
  await ensureAcceptancePackage(database);
  await ensureHakedisCenter(database);
}

async function checkSchemaVersion(database: Database) {
  try {
    const current = await database.prepare("SELECT value FROM app_metadata WHERE key = 'schema_version'").first<{ value: string }>();
    if (current?.value === CURRENT_SCHEMA_VERSION) return;
  } catch {
    // İlk kurulumda tablo henüz bulunmaz; aşağıdaki güvenli kurulum oluşturur.
  }
  await initializeSchema();
}

async function initializeSchema() {
  const database = getDb();
  for (const statement of schemaStatements) {
    await database.prepare(statement).run();
  }

  await initializeService(database);
  const userColumns = await database.prepare("PRAGMA table_info(users)").all<{ name: string }>();
  if (!userColumns.results.some((column) => column.name === "username")) {
    await database.prepare("ALTER TABLE users ADD COLUMN username TEXT").run();
  }
  await database.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username ON users(username)").run();

  for (const table of ["payment_records", "expenses", "cash_balances", "manual_debts", "attachments", "audit_logs"] as const) {
    const columns = await database.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>();
    if (!columns.results.some((column) => column.name === "organization_id")) {
      await database.prepare(`ALTER TABLE ${table} ADD COLUMN organization_id TEXT`).run();
    }
  }
  for (const [table, column, definition] of [
    ["agent_chats", "access_scope", "TEXT"],
    ["mfa_challenges", "attempts", "INTEGER NOT NULL DEFAULT 0"],
    ["user_security", "last_totp_counter", "INTEGER NOT NULL DEFAULT -1"],
    ["user_security", "mfa_setup_expires_at", "TEXT"],
    // MFA: tek seferlik 14 günlük erteleme ve tek kullanımlık kurtarma kodları (SHA-256 özetleri, JSON dizi).
    ["user_security", "mfa_deferred_until", "TEXT"],
    ["user_security", "recovery_codes", "TEXT"],
    // Müşteri imzası (isteğe bağlı, doğrulanmış SVG yolu). Mevcut satırlar NULL kalır.
    ["service_approvals", "signature_path", "TEXT"],
  ]) {
    const columns = await database.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>();
    if (!columns.results.some(c => c.name === column)) await database.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`).run();
  }
  const attachmentColumns = await database.prepare("PRAGMA table_info(attachments)").all<{ name: string }>();
  if (!attachmentColumns.results.some((column) => column.name === "scan_status")) {
    await database.prepare("ALTER TABLE attachments ADD COLUMN scan_status TEXT NOT NULL DEFAULT 'legacy'").run();
  }
  if (!attachmentColumns.results.some((column) => column.name === "scan_details")) {
    await database.prepare("ALTER TABLE attachments ADD COLUMN scan_details TEXT").run();
  }
  const paymentColumns = await database.prepare("PRAGMA table_info(payment_records)").all<{ name: string }>();
  if (!paymentColumns.results.some((column) => column.name === "paid_amount")) {
    await database.prepare("ALTER TABLE payment_records ADD COLUMN paid_amount REAL NOT NULL DEFAULT 0").run();
  }
  if (!paymentColumns.results.some((column) => column.name === "payment_status")) {
    await database.prepare("ALTER TABLE payment_records ADD COLUMN payment_status TEXT NOT NULL DEFAULT 'planned'").run();
  }
  if (!paymentColumns.results.some((column) => column.name === "paid_at")) {
    await database.prepare("ALTER TABLE payment_records ADD COLUMN paid_at TEXT").run();
  }
  if (!paymentColumns.results.some((column) => column.name === "missing_fields")) {
    await database.prepare("ALTER TABLE payment_records ADD COLUMN missing_fields TEXT NOT NULL DEFAULT '[]'").run();
  }
  await migrateTreasuryCurrencyTables(database);
  await database.prepare("CREATE INDEX IF NOT EXISTS idx_payment_org ON payment_records(organization_id)").run();
  await database.prepare("CREATE INDEX IF NOT EXISTS idx_expense_org ON expenses(organization_id)").run();
  await database.prepare("CREATE INDEX IF NOT EXISTS idx_attachment_org ON attachments(organization_id)").run();
  await database.prepare("CREATE INDEX IF NOT EXISTS idx_manual_debt_org ON manual_debts(organization_id)").run();
  await database.prepare("CREATE INDEX IF NOT EXISTS idx_manual_debt_status ON manual_debts(status)").run();
  await database.prepare(`INSERT OR IGNORE INTO organizations
    (id, name, slug, kind, plan, subscription_status, trial_ends_at)
    VALUES (?, 'Teksanor Yönetim', 'teksanor-yonetim', 'business', 'founder', 'active', NULL)`).bind(DEFAULT_ORGANIZATION_ID).run();
  await database.prepare(`INSERT OR IGNORE INTO organization_profiles
    (organization_id, legal_name, sector, about)
    VALUES (?, 'Teksanor Yönetim', 'Platform yönetimi', 'Platform yöneticilerinin varsayılan çalışma alanı.')`)
    .bind(DEFAULT_ORGANIZATION_ID).run();
  await database.prepare(`INSERT OR IGNORE INTO organization_member_access
    (organization_id, user_id, job_role, department, access_profile)
    SELECT organization_id, user_id,
      CASE role WHEN 'owner' THEN 'owner' WHEN 'admin' THEN 'company_admin' ELSE 'employee' END,
      NULL,
      CASE role WHEN 'owner' THEN 'owner' WHEN 'admin' THEN 'company_admin' ELSE 'employee' END
    FROM organization_members`).run();

  await database.prepare("UPDATE payment_records SET organization_id = ? WHERE organization_id IS NULL").bind(DEFAULT_ORGANIZATION_ID).run();
  await database.prepare("UPDATE expenses SET organization_id = ? WHERE organization_id IS NULL").bind(DEFAULT_ORGANIZATION_ID).run();
  await database.prepare("UPDATE cash_balances SET organization_id = ? WHERE organization_id IS NULL").bind(DEFAULT_ORGANIZATION_ID).run();
  await database.prepare("UPDATE manual_debts SET organization_id = ? WHERE organization_id IS NULL").bind(DEFAULT_ORGANIZATION_ID).run();
  await database.prepare("UPDATE attachments SET organization_id = ? WHERE organization_id IS NULL").bind(DEFAULT_ORGANIZATION_ID).run();
  await database.prepare("UPDATE audit_logs SET organization_id = ? WHERE organization_id IS NULL").bind(DEFAULT_ORGANIZATION_ID).run();
  await database.prepare(`INSERT OR IGNORE INTO organization_period_summaries
    (id, organization_id, period, total_limit, total_debt, restructuring, monthly_payment, next_installment,
     overdraft_debt, overdraft_limit, minimum_payment, expense_total, sort_order)
    SELECT id || '-org', ?, period, total_limit, total_debt, restructuring, monthly_payment, next_installment,
      overdraft_debt, overdraft_limit, minimum_payment, expense_total, sort_order FROM period_summaries`)
    .bind(DEFAULT_ORGANIZATION_ID).run();
  await database.prepare(`INSERT OR IGNORE INTO organization_reference_rates (organization_id, code, rate_try, updated_by, updated_at)
    SELECT ?, code, rate_try, updated_by, updated_at FROM reference_rates`).bind(DEFAULT_ORGANIZATION_ID).run();
  await database.prepare(`INSERT INTO app_metadata (key, value, updated_at) VALUES ('schema_version', ?, CURRENT_TIMESTAMP)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`)
    .bind(CURRENT_SCHEMA_VERSION).run();
}

async function migrateTreasuryCurrencyTables(database: Database) {
  const cashSchema = await database.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'cash_balances'").first<{ sql: string }>();
  if (cashSchema?.sql?.includes("CHECK (currency")) {
    await database.batch([
      database.prepare(`CREATE TABLE IF NOT EXISTS cash_balances_v2 (
      id TEXT PRIMARY KEY, account_name TEXT NOT NULL, currency TEXT NOT NULL, amount REAL NOT NULL DEFAULT 0,
      manual_rate REAL, note TEXT, created_by TEXT REFERENCES users(id), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      organization_id TEXT REFERENCES organizations(id))`),
      database.prepare(`INSERT OR IGNORE INTO cash_balances_v2
      (id, account_name, currency, amount, manual_rate, note, created_by, created_at, organization_id)
      SELECT id, account_name, currency, amount, NULL, note, created_by, created_at, organization_id FROM cash_balances`),
      database.prepare("DROP TABLE cash_balances"),
      database.prepare("ALTER TABLE cash_balances_v2 RENAME TO cash_balances"),
    ]);
  } else {
    const columns = await database.prepare("PRAGMA table_info(cash_balances)").all<{ name: string }>();
    if (!columns.results.some((column) => column.name === "manual_rate")) await database.prepare("ALTER TABLE cash_balances ADD COLUMN manual_rate REAL").run();
  }

  const debtSchema = await database.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'manual_debts'").first<{ sql: string }>();
  if (debtSchema?.sql?.includes("CHECK (currency")) {
    await database.batch([
      database.prepare(`CREATE TABLE IF NOT EXISTS manual_debts_v2 (
      id TEXT PRIMARY KEY, lender_name TEXT NOT NULL, debt_type TEXT NOT NULL DEFAULT 'cash', currency TEXT NOT NULL,
      amount REAL NOT NULL DEFAULT 0, manual_rate REAL, due_date TEXT, note TEXT,
      status TEXT NOT NULL CHECK (status IN ('open', 'paid')) DEFAULT 'open', created_by TEXT REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, organization_id TEXT REFERENCES organizations(id))`),
      database.prepare(`INSERT OR IGNORE INTO manual_debts_v2
      (id, lender_name, debt_type, currency, amount, manual_rate, due_date, note, status, created_by, created_at, organization_id)
      SELECT id, lender_name, debt_type, currency, amount, manual_rate, due_date, note, status, created_by, created_at, organization_id FROM manual_debts`),
      database.prepare("DROP TABLE manual_debts"),
      database.prepare("ALTER TABLE manual_debts_v2 RENAME TO manual_debts"),
    ]);
  }
}

export function createId(prefix: string) {
  return `${prefix}_${crypto.randomUUID()}`;
}

export async function refreshOrganizationPeriodSummary(organizationId: string, period: string) {
  await getDb().batch(organizationPeriodSummaryStatements(organizationId, period));
}

/** Include derived totals in the same transaction as the financial mutation. */
export function organizationPeriodSummaryStatements(organizationId: string, period: string) {
  const database = getDb();
  return [database.prepare(`INSERT OR IGNORE INTO organization_period_summaries
    (id, organization_id, period, sort_order)
    VALUES (?, ?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM organization_period_summaries WHERE organization_id = ?))`)
    .bind(createId("summary"), organizationId, period, organizationId),
  database.prepare(`UPDATE organization_period_summaries SET
    total_limit = COALESCE((SELECT SUM(total_limit) FROM payment_records WHERE organization_id = ? AND period = ? AND workflow_status = 'approved'), 0),
    total_debt = COALESCE((SELECT SUM(MAX(total_debt - paid_amount, 0)) FROM payment_records WHERE organization_id = ? AND period = ? AND workflow_status = 'approved'), 0),
    restructuring = COALESCE((SELECT SUM(restructuring) FROM payment_records WHERE organization_id = ? AND period = ? AND workflow_status = 'approved'), 0),
    monthly_payment = COALESCE((SELECT SUM(monthly_payment) FROM payment_records WHERE organization_id = ? AND period = ? AND workflow_status = 'approved'), 0),
    next_installment = COALESCE((SELECT SUM(next_installment) FROM payment_records WHERE organization_id = ? AND period = ? AND workflow_status = 'approved'), 0),
    overdraft_debt = COALESCE((SELECT SUM(overdraft_debt) FROM payment_records WHERE organization_id = ? AND period = ? AND workflow_status = 'approved'), 0),
    overdraft_limit = COALESCE((SELECT SUM(overdraft_limit) FROM payment_records WHERE organization_id = ? AND period = ? AND workflow_status = 'approved'), 0),
    minimum_payment = COALESCE((SELECT SUM(minimum_payment) FROM payment_records WHERE organization_id = ? AND period = ? AND workflow_status = 'approved'), 0),
    expense_total = COALESCE((SELECT SUM(amount) FROM expenses WHERE organization_id = ? AND period = ? AND workflow_status = 'approved'), 0)
    WHERE organization_id = ? AND period = ?`)
    .bind(
      organizationId, period, organizationId, period, organizationId, period, organizationId, period,
      organizationId, period, organizationId, period, organizationId, period, organizationId, period,
      organizationId, period, organizationId, period,
    )];
}

/** Build an audit statement for the same D1 batch as its mutation.
 * onlyIfChanged must immediately follow the mutation in that batch: changes()
 * then describes that statement, not an unrelated request or earlier read.
 */
export function auditStatement(
  userId: string | null,
  action: string,
  entityType: string,
  entityId: string | null,
  details?: string,
  organizationId?: string | null,
  onlyIfChanged = false,
) {
  return getDb()
    .prepare("INSERT INTO audit_logs (id, user_id, action, entity_type, entity_id, details, organization_id) SELECT ?, ?, ?, ?, ?, ?, ?" + (onlyIfChanged ? " WHERE changes() > 0" : ""))
    .bind(createId("audit"), userId, action, entityType, entityId, details ?? null, organizationId ?? null);
}

export async function addAudit(
  userId: string | null, action: string, entityType: string, entityId: string | null,
  details?: string, organizationId?: string | null,
) {
  await auditStatement(userId, action, entityType, entityId, details, organizationId).run();
}

