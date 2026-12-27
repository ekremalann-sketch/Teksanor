// Uygulamanın tek menü kaynağı. Ortak kabuk bütün ekranlarda (panel dahil) menüyü buradan çizer.
// Buradaki süzme yalnız görünürlüktür; yetki her uçta sunucuda ayrıca denetlenir.
import type { AccessProfile } from "./access-rules";
import { mainMenu, otherModules } from "./menu";
import { homeFor } from "./role-navigation";
import { isStockKeeper } from "./service-staff";

export type NavIcon = "home" | "service" | "calendar" | "customers" | "progress" | "accounting" | "reports" | "stock" | "cash" | "forms" | "stages" | "assets" | "maintenance"
  | "tasks" | "orders" | "visits" | "projects" | "procurement" | "hr" | "risks" | "files" | "automations" | "agents" | "expenses" | "departments" | "company" | "users" | "privacy" | "admin" | "security";
export type NavItem = { href: string; label: string; icon: NavIcon };
export type NavGroup = { label: string; items: NavItem[]; collapsed?: boolean };
export type NavContext = {
  profile: AccessProfile; department?: string | null; viewModules: readonly string[]; sector?: string | null;
  organizationKind?: string; canManage: boolean; platformAdmin: boolean; viewAs?: boolean;
};

const MANAGERS: readonly string[] = ["owner", "company_admin", "ceo", "manager"];
const FINANCE: readonly string[] = ["owner", "company_admin", "ceo", "finance"];
const panel = (id: string) => `/panel#panel=${id}`;

/** "Diğer" altındaki panel ekranları; hangilerinin görüneceğini firmanın sektörü ve kişinin yetkisi belirler. */
const OTHER: Record<string, NavItem> = {
  tasks: { href: panel("tasks"), label: "Görevler", icon: "tasks" },
  "work-orders": { href: panel("work-orders"), label: "İş emirleri", icon: "orders" },
  "field-visits": { href: panel("field-visits"), label: "Saha ziyaretleri", icon: "visits" },
  projects: { href: panel("projects"), label: "Projeler", icon: "projects" },
  procurement: { href: panel("procurement"), label: "Satın alma", icon: "procurement" },
  hr: { href: panel("hr"), label: "Çalışanlar", icon: "hr" },
  risks: { href: panel("risks"), label: "Risk ve kalite", icon: "risks" },
  expenses: { href: panel("expenses"), label: "Gelir ve giderler", icon: "expenses" },
  files: { href: panel("files"), label: "Belgeler", icon: "files" },
  automations: { href: panel("automations"), label: "Otomasyon merkezi", icon: "automations" },
  agents: { href: panel("agents"), label: "Yapay zekâ ekibi", icon: "agents" },
};

export function navigationFor(c: NavContext): NavGroup[] {
  const can = (id: string) => c.viewModules.includes(id);
  const manager = MANAGERS.includes(c.profile), finance = FINANCE.includes(c.profile);
  const home = homeHref(c);
  const main = new Set<string>(mainMenu(can).map((item) => item.key));
  const others = new Set(otherModules(c.sector, can));
  const item = (show: boolean, href: string, label: string, icon: NavIcon): NavItem[] => (show ? [{ href, label, icon }] : []);
  const groups: NavGroup[] = [
    { label: "Ana Çalışma Alanı", items: [
      ...item(main.has("today") && !["employee", "finance"].includes(c.profile), "/panel", home === "/panel" ? "Ana sayfa" : "Genel bakış", "home"),
      ...item(can("work-orders"), "/servis", "Servis masası", "service"),
      ...item(main.has("calendar"), "/servis/plan", "Planlama", "calendar"),
      ...item(main.has("customers"), panel("crm"), "Müşteriler", "customers"),
      ...item(can("payments"), "/hakedis", "Hak ediş", "progress"),
      ...item(finance && can("payments"), "/muhasebe", "Muhasebe", "accounting"),
      ...item(can("reports") && c.profile !== "hr", panel("reports"), "Raporlar", "reports"),
    ] },
    { label: "Servis Alt Modülleri", items: [
      ...item(others.has("assets"), panel("assets"), "Ekipmanlar", "assets"),
      ...item(others.has("maintenance"), panel("maintenance"), "Bakım planları", "maintenance"),
      ...item(can("work-orders") && (manager || isStockKeeper(c)), "/servis/stok", "Stok ve parça", "stock"),
      ...item(manager || c.profile === "finance", "/servis/kasa", "Gün sonu kasa", "cash"),
      ...item(manager && can("work-orders"), "/servis/sablonlar", "Form şablonları", "forms"),
      ...item(manager && can("work-orders"), "/servis/akis", "İş aşamaları", "stages"),
    ] },
    { label: "Diğer", collapsed: true, items: [
      ...Object.entries(OTHER).filter(([id]) => (["tasks", "work-orders", "field-visits", "expenses"].includes(id) ? can(id) : others.has(id))).map(([, entry]) => entry),
      ...item(can("departments"), "/birimler", "Birim süreçleri", "departments"),
    ] },
    { label: "Yönetim & Uyum", collapsed: true, items: [
      ...item(can("company"), panel("company"), "Firma bilgileri", "company"),
      ...item(c.canManage && !c.viewAs, "/kullanicilar", "Kullanıcılar ve yetki", "users"),
      ...item(c.canManage && !c.viewAs, "/veri-yonetimi", "Veri yönetimi (KVKK)", "privacy"),
      ...item((c.canManage || c.platformAdmin) && !c.viewAs, panel("admin"), "Yönetim merkezi", "admin"),
      ...item(true, "/hesap-guvenligi", "Hesap güvenliği", "security"),
    ] },
  ];
  return groups.filter((group) => group.items.length > 0);
}

/** Marka ve "Ana sayfa" bağlantısı: kişinin rolündeki ilk ekran. */
export const homeHref = (c: Pick<NavContext, "profile" | "department">) => homeFor(c).replace(/#panel=overview$/, "");

/** Servis ekranlarının sekmeleri menüyle aynı yetki süzgecinden geçer. */
export function serviceTabs(groups: readonly NavGroup[]): { href: string; label: string }[] {
  const allowed = new Set(groups.flatMap((group) => group.items.map((entry) => entry.href)));
  return [["/servis", "İşler"], ["/servis/plan", "Planlama"], ["/servis/stok", "Stok"], ["/servis/kasa", "Kasa"], ["/servis/sablonlar", "Formlar"], ["/servis/akis", "Aşamalar"]]
    .filter(([href]) => allowed.has(href)).map(([href, label]) => ({ href, label }));
}
