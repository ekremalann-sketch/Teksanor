import {TECHNICAL_SERVICE_FLOW,transitionsOf} from "@/lib/flow-definition";
import {moneyToCents} from "@/lib/money-input";
import {getDb,type Database} from "./db";
import {requestSafeInitializer} from "./request-safe-initializer";
import {serviceQuoteSchema} from "./service-quotes";
import {servicePartSchemas} from "./service-parts";
import {servicePaymentSchemas} from "./service-payments";
import {serviceTrackingSchema} from "./service-tracking";
import {serviceExpenseSchema} from "./service-cash";
import {serviceFlowSchema,serviceStageApprovalSchema} from "./flow-store";
export const serviceSchema=[
`CREATE TABLE IF NOT EXISTS service_jobs (
 id TEXT PRIMARY KEY REFERENCES work_orders(id), organization_id TEXT NOT NULL REFERENCES organizations(id),
 asset_id TEXT, assigned_user_id TEXT REFERENCES users(id), outcome TEXT NOT NULL DEFAULT '',
 stage TEXT NOT NULL DEFAULT 'requested', version INTEGER NOT NULL DEFAULT 1,
 previous_job_id TEXT REFERENCES service_jobs(id),
 quote_cents INTEGER NOT NULL DEFAULT 0 CHECK(quote_cents>=0), labor_cents INTEGER NOT NULL DEFAULT 0 CHECK(labor_cents>=0),
 parts_cents INTEGER NOT NULL DEFAULT 0 CHECK(parts_cents>=0), travel_cents INTEGER NOT NULL DEFAULT 0 CHECK(travel_cents>=0),
 paid_cents INTEGER NOT NULL DEFAULT 0 CHECK(paid_cents>=0), currency TEXT NOT NULL DEFAULT 'TRY',
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
`CREATE TABLE IF NOT EXISTS service_approvals (
 id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, job_id TEXT NOT NULL REFERENCES service_jobs(id),
 token_hash TEXT NOT NULL UNIQUE, purpose TEXT NOT NULL, job_version INTEGER NOT NULL,
 expires_at TEXT NOT NULL, approved_at TEXT, approved_by TEXT, revoked_at TEXT,
 created_by TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
`CREATE INDEX IF NOT EXISTS service_org_stage ON service_jobs(organization_id,stage)`,
];
// Eklemeli genişletmeler: saha kontrol listeleri. Yeni kurulumda ve mevcut canlı veri tabanında
// (ilk servis isteğinde) aynı CREATE … IF NOT EXISTS ifadeleri çalışır; mevcut tablolara dokunmaz.
export const serviceExtensionSchema=[
serviceQuoteSchema,
...servicePartSchemas,
...servicePaymentSchemas,
serviceTrackingSchema,
serviceExpenseSchema,
serviceFlowSchema,
serviceStageApprovalSchema,
`CREATE TABLE IF NOT EXISTS service_visits (
 id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, job_id TEXT NOT NULL REFERENCES service_jobs(id),
 assigned_user_id TEXT NOT NULL REFERENCES users(id), scheduled_date TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'planned' CHECK(status IN ('planned','done','parts_waiting','customer_absent','cancelled')),
 note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, closed_at TEXT
)`,
`CREATE UNIQUE INDEX IF NOT EXISTS service_one_planned_visit ON service_visits(job_id) WHERE status='planned'`,
`CREATE TABLE IF NOT EXISTS service_payment_history (
 organization_id TEXT NOT NULL, job_id TEXT NOT NULL REFERENCES service_jobs(id), version INTEGER NOT NULL,
 before_cents INTEGER NOT NULL, after_cents INTEGER NOT NULL, actor_id TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(job_id,version)
)`,
`CREATE TABLE IF NOT EXISTS service_checklist_templates (
 id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, name TEXT NOT NULL, items TEXT NOT NULL,
 active INTEGER NOT NULL DEFAULT 1, created_by TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
`CREATE TABLE IF NOT EXISTS service_job_checklists (
 id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, job_id TEXT NOT NULL REFERENCES service_jobs(id),
 template_id TEXT NOT NULL, name TEXT NOT NULL, items TEXT NOT NULL, answers TEXT NOT NULL DEFAULT '{}',
 version INTEGER NOT NULL DEFAULT 1, completed_at TEXT, updated_by TEXT, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(job_id, template_id)
)`,
`CREATE INDEX IF NOT EXISTS service_checklist_org ON service_checklist_templates(organization_id,active)`,
`CREATE INDEX IF NOT EXISTS service_job_checklist_job ON service_job_checklists(job_id)`,
];
export async function initializeService(db:Database){for(const sql of [...serviceSchema,...serviceExtensionSchema])await db.prepare(sql).run();}
// Yalnız eklemeli geçiş: mevcut canlı veri tabanında imza sütunu ve kontrol listesi tabloları yoksa ekler.
// Genel şema sürümü bilerek yükseltilmedi; o yol tüm kurulum adımlarını (eski tablolardan
// kopyalama dahil) yeniden çalıştırır. Bu fonksiyon yalnız yeni tablo/sütun ekler.
const initializeServiceColumns=requestSafeInitializer(async(db:Database)=>{
  const jobs = await db.prepare("PRAGMA table_info(service_jobs)").all<{name:string}>();
  if(jobs.results.length&&!jobs.results.some(c=>c.name==="previous_job_id")){
   try{await db.prepare("ALTER TABLE service_jobs ADD COLUMN previous_job_id TEXT REFERENCES service_jobs(id)").run();}
   catch(e){if(!/duplicate column/i.test(String(e)))throw e;}
  }
  const cols=await db.prepare("PRAGMA table_info(service_approvals)").all<{name:string}>();
  for(const sql of serviceExtensionSchema)await db.prepare(sql).run();
  // Stok ekranı alanları (yalnız ekleme): satış fiyatı, kritik seviye, barkod.
  const partCols=(await db.prepare("PRAGMA table_info(service_parts)").all<{name:string}>()).results.map(c=>c.name);
  for(const [name,def] of [["sale_price_cents","INTEGER NOT NULL DEFAULT 0"],["critical_level","INTEGER NOT NULL DEFAULT 0"],["barcode","TEXT"]] as const){
   if(partCols.length&&!partCols.includes(name)){try{await db.prepare(`ALTER TABLE service_parts ADD COLUMN ${name} ${def}`).run();}catch(e){if(!/duplicate column/i.test(String(e)))throw e;}}
  }
  // T6: saat aralığı ve yolda/adreste zamanları (yalnız ekleme).
  const jobCols=jobs.results.map(c=>c.name);
  for(const name of ["time_window","on_way_at","arrived_at"]){
   if(jobCols.length&&!jobCols.includes(name)){try{await db.prepare(`ALTER TABLE service_jobs ADD COLUMN ${name} TEXT`).run();}catch(e){if(!/duplicate column/i.test(String(e)))throw e;}}
  }
  if(cols.results.length&&!cols.results.some(c=>c.name==="signature_path")){
   try{await db.prepare("ALTER TABLE service_approvals ADD COLUMN signature_path TEXT").run();}
   catch(e){if(!/duplicate column/i.test(String(e)))throw e;} // eşzamanlı ilk istek
  }
 });
export function ensureServiceColumns(db:Database=getDb()){
 return initializeServiceColumns(db);
}
export function cents(value:unknown){if(typeof value==="string"){const parsed=moneyToCents(value);if(parsed!==null){if(parsed<0||parsed>10000000000)throw new Error("Tutar 0–100.000.000 TL arasında olmalı.");return parsed;}}const n=Number(value);if(!Number.isFinite(n)||n<0||n>100000000)throw new Error("Tutar 0–100.000.000 TL arasında olmalı.");return Math.round(n*100);}
// T4: geçişler artık akış tanımından okunur (lib/flow-definition.ts).
export const transitions:Record<string,string[]>=transitionsOf(TECHNICAL_SERVICE_FLOW);
// Kullanıcıya gösterilmesi güvenli, elle yazılmış iş kuralı mesajları için.
export class ServiceRuleError extends Error {}
export function validateTransition(current:string,next:string){if(current!==next&&!transitions[current]?.includes(next))throw new ServiceRuleError("Bu durum değişikliği için önceki adımları tamamlayın.");}
/** KDV hariç teklif tutarı; KDV seçimi yapılmamış eski kayıtta tutar olduğu gibi kalır. */
export function netQuote(job:{quote_cents:number;vat_mode?:string|null;vat_rate?:number|null}){return job.vat_mode&&job.vat_rate!=null?Math.round(job.quote_cents*100/(100+Number(job.vat_rate))):job.quote_cents;}
export function totals(job:{quote_cents:number;labor_cents:number;parts_cents:number;travel_cents:number;paid_cents:number;vat_mode?:string|null;vat_rate?:number|null}){const cost=job.labor_cents+job.parts_cents+job.travel_cents;return {cost_cents:cost,margin_cents:netQuote(job)-cost,remaining_cents:Math.max(0,job.quote_cents-job.paid_cents)};}
export async function serviceJob(id:string,organizationId:string){return getDb().prepare(`SELECT w.title,w.description,w.customer_name,w.location,w.scheduled_date,w.order_number,w.assigned_to,s.*,a.name AS asset_name,a.asset_code,c.phone AS customer_phone,c.email AS customer_email,c.address AS customer_address,c.tax_number AS customer_tax_number,c.tax_office AS customer_tax_office
 FROM service_jobs s JOIN work_orders w ON w.id=s.id AND w.organization_id=s.organization_id
 LEFT JOIN customers c ON c.id=s.customer_id AND c.organization_id=s.organization_id
 LEFT JOIN assets a ON a.id=s.asset_id AND a.organization_id=s.organization_id WHERE s.id=? AND s.organization_id=?`).bind(id,organizationId).first<Record<string,unknown>>();}
