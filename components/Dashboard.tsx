"use client";
import { notificationHref } from "@/lib/notification-links";
import {goToLogin,goToMfaSetup} from "@/lib/workspace-navigation";
import { mainMenu, otherModules } from "@/lib/menu";
import { todayAlerts } from "@/lib/today-alerts";
import { forgetOrganization, rememberOrganization, signOut } from "@/lib/org-client";
import Field from "@/components/shared/Field";
import ExportMenu from "@/components/shared/ExportMenu";
import { runLimited } from "@/lib/request-pool";
import { filterList, listScope } from "@/lib/list-filter";
import AttentionStrip from "./shared/AttentionStrip";
import DepartmentWorkspace from "./DepartmentWorkspace";

import { useCallback, Fragment, useDeferredValue, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { accessRules, homeFor, type AccessProfile } from "@/lib/access-rules";
import { useModalKeys } from "./shared/useModalKeys";
import { ScreenHelpBox } from "./shared/ScreenHelpBox";
import {
  AlertOctagon, AlertTriangle, ArrowDownRight, ArrowLeft, ArrowRight, ArrowUpRight, Banknote, BarChart3, Bell, Bot, BriefcaseBusiness, Building2, Check,
  CheckSquare, CircleDollarSign, Coins, CreditCard, Database, Download, FileSpreadsheet, Files,
  CalendarCheck2, Factory, Gauge, HandCoins, Landmark, LayoutDashboard, LogOut, MapPin, Menu, MoreHorizontal, Plus, Search,
  Inbox, KeyRound, Pencil, Settings, ShieldCheck, Shield, ShoppingCart, Trash2, Upload, UserPlus, Users, Users2, WalletCards, Workflow, Wrench, X, Zap,
} from "lucide-react";
import {
  TasksView, WorkOrdersView, FieldVisitsView, ProcurementView, CrmView, HrView, RisksView, AutomationsView,
  AgentWorkforceView, OverviewModuleWidgets,
  type Task, type WorkOrder, type FieldVisit, type ProcurementRequest, type Customer, type Employee, type Risk, type AutomationRule,
} from "./modules/OperationsModules";
import { AssetsView, MaintenanceView, type Asset, type MaintenancePlan } from "./modules/AssetMaintenanceModules";
import { paymentImportPayload } from "@/lib/finance";
import FlowsCard from "./home/FlowsCard";
import { TodayCard } from "./home/TodayCard";
import { DEPARTMENTS } from "@/lib/department-catalog";

type User = { id: string; username: string; fullName: string; role: "admin" | "user" };
type Summary = {
  id: string; period: string; total_limit: number; total_debt: number; restructuring: number;
  monthly_payment: number; next_installment: number; overdraft_debt: number; overdraft_limit: number;
  minimum_payment: number; expense_total: number; sort_order: number;
};
const EMPTY_SUMMARY: Summary = {
  id: "empty", period: "", total_limit: 0, total_debt: 0, restructuring: 0, monthly_payment: 0, next_installment: 0,
  overdraft_debt: 0, overdraft_limit: 0, minimum_payment: 0, expense_total: 0, sort_order: 0,
};
type Payment = {
  id: string; period: string; owner_name: string; bank_name: string; account_name: string;
  total_limit: number; total_debt: number; restructuring: number; monthly_payment: number;
  next_installment: number; overdraft_debt: number; overdraft_limit: number; interest_rate: number;
  interest_debt: number; minimum_payment: number; due_date: string | null; important_note: string | null;
  paid_amount: number; payment_status: "planned" | "partial" | "paid" | "overdue"; paid_at: string | null;
  missing_fields?: string;
  workflow_status: "draft" | "submitted" | "approved";
};
type Expense = { id: string; period: string; owner_name: string; category: string; description: string; amount: number; workflow_status: string; created_at: string };
// Son faaliyet satırına tıklanınca ilgili ekran açılır ("/" ile başlayan tam sayfa, diğerleri panel sekmesi).
const ACTIVITY_TARGET: Record<string, string> = {
  department_process: "/birimler", work_order: "/servis", field_visit: "field-visits", task: "tasks", project: "projects", risk: "risks",
  procurement_request: "procurement", employee: "hr", customer: "crm", customer_interaction: "crm", asset: "assets", maintenance_plan: "maintenance",
  payment_record: "payments", expense: "expenses", automation_rule: "automations", user: "users", attachment: "files", organization_profile: "company",
  hakedis_contract: "/hakedis", hakedis_report: "/hakedis",
};
type Activity = { id: string; full_name?: string; action: string; entity_type: string; details?: string; created_at: string };
type FileItem = { id: string; file_name: string; content_type: string; size_bytes: number; full_name: string; created_at: string };
type Organization = { id: string; name: string; slug: string; kind: "business" | "personal"; plan: string; subscription_status: string; trial_ends_at: string | null; membership_role: "owner" | "admin" | "member"; view_as?: boolean };
type MemberAccess = { profile: string; jobRole: string; department: string | null; label: string; viewModules: string[]; editModules: string[] };
type CompanyProfile = { legal_name?: string; tax_office?: string; tax_number?: string; mersis_number?: string; trade_registry_number?: string; sector?: string; phone?: string; email?: string; website?: string; address?: string; about?: string; logo_data_url?: string | null; logo_mime?: string | null; brand_color?: string | null; signatory_name?: string | null; signatory_title?: string | null; bank_name?: string | null; iban?: string | null } | null;
type DashboardData = { user: User; organization: Organization; organizations: Organization[]; profile: CompanyProfile; summaries: Summary[]; payments: Payment[]; expenses: Expense[]; attentionCount: number; activity: Activity[]; access: MemberAccess };
type CashBalance = { id: string; account_name: string; currency: string; amount: number; note?: string; rate_used: number; rate_ready: boolean; tl_equivalent: number };
type ManualDebt = { id: string; lender_name: string; debt_type: string; currency: string; amount: number; due_date?: string; note?: string; status: string; rate_used: number; rate_ready: boolean; tl_equivalent: number };
type TreasuryData = {
  fx: {
    TRY: number; USD: number; EUR: number; rates: Record<string, number>; sourceDate: string; sourceLabel: string; live: boolean;
    goldRates: Record<string, number>; goldSourceDate: string; goldSourceLabel: string; goldLive: boolean; goldOunceUsd: number;
  };
  references: Record<string, number>;
  balances: CashBalance[];
  debts: ManualDebt[];
  summary: { totalCashTL: number; totalManualDebtTL: number; latestExpenseTL: number; netAfterDebtAndExpense: number; unresolvedGoldCount: number };
};
type Project = { id: string; name: string; code?: string; department: string; owner_name?: string; status: "planning" | "active" | "on_hold" | "completed"; priority: string; start_date?: string; target_date?: string; budget: number; progress: number; description?: string };
type ServiceHealth = { ok: boolean; dependency?: "database" | "schema" | "storage"; checkedAt?: string; capabilities?: { storage: "available" | "disabled" } };

const navItems = [
  { id: "overview", label: "Ana sayfa", icon: LayoutDashboard },
  { id: "departments", label: "Departmanlar", icon: Building2 },
  { id: "rd", label: "Ar-Ge çalışma alanı", icon: Bot },
  { id: "projects", label: "Projeler", icon: BriefcaseBusiness },
  { id: "tasks", label: "Görevler", icon: CheckSquare },
  { id: "work-orders", label: "İş emirleri", icon: Wrench },
  { id: "assets", label: "Ekipmanlar", icon: Factory },
  { id: "maintenance", label: "Bakım planları", icon: CalendarCheck2 },
  { id: "field-visits", label: "Saha ziyaretleri", icon: MapPin },
  { id: "procurement", label: "Satın alma", icon: ShoppingCart },
  { id: "crm", label: "Müşteri yönetimi", icon: UserPlus },
  { id: "hr", label: "Çalışanlar", icon: Users2 },
  { id: "risks", label: "Risk ve kalite", icon: AlertOctagon },
  { id: "automations", label: "Otomasyon merkezi", icon: Zap },
  { id: "agents", label: "Yapay zekâ ekibi", icon: Bot },
  { id: "financial", label: "Finansal durum", icon: Landmark },
  { id: "payments", label: "Ödemeler ve borçlar", icon: CreditCard },
  { id: "expenses", label: "Gelir ve giderler", icon: WalletCards },
  { id: "treasury", label: "Nakit ve borçlar", icon: HandCoins },
  { id: "reports", label: "Raporlar", icon: BarChart3 },
  { id: "files", label: "Belgeler", icon: Files },
  { id: "company", label: "Firma bilgileri", icon: Building2 },
  { id: "users", label: "Kullanıcılar", icon: Users, admin: true },
] as const;

// T2: Sade menü 5 madde (lib/menu.ts). Aynı işe giden ekranlar tek başlıkta toplanır ve bölümün üstünde sekme olarak görünür.
const MENU_ICONS: Record<string, typeof LayoutDashboard> = { today: LayoutDashboard, work: CheckSquare, calendar: CalendarCheck2, customers: UserPlus, money: Landmark };
const HOUSEHOLD_MODULES: string[] = ["financial", "payments", "treasury"];
const TAB_LABELS: Record<string, string> = {
  tasks: "Görevler", "work-orders": "İş emirleri", "field-visits": "Saha ziyaretleri", assets: "Ekipmanlar", maintenance: "Bakım planları",
  financial: "Özet", payments: "Ödemeler ve borçlar", expenses: "Gelir ve gider", treasury: "Nakit", reports: "Raporlar",
};

const money = new Intl.NumberFormat("tr-TR", { style: "currency", currency: "TRY", maximumFractionDigits: 0 });
const number = new Intl.NumberFormat("tr-TR", { maximumFractionDigits: 0 });
const formatMoney = (value: number) => money.format(Number(value || 0));
const shortMoney = (value: number) => value >= 1_000_000 ? `${(value / 1_000_000).toLocaleString("tr-TR", { maximumFractionDigits: 2 })} Mn ₺` : `${number.format(value / 1000)} Bin ₺`;
const statusText = { approved: "Kaydedildi", submitted: "Kaydedildi", draft: "Kaydedildi" };
function paymentFieldMissing(payment: Payment, field: string) {
  try { return (JSON.parse(payment.missing_fields || "[]") as string[]).includes(field); } catch { return false; }
}

export default function Dashboard() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [organizationId, setOrganizationId] = useState("");
  const [treasury, setTreasury] = useState<TreasuryData | null>(null);
  const [files, setFiles] = useState<FileItem[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [workOrders, setWorkOrders] = useState<WorkOrder[]>([]);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [maintenancePlans, setMaintenancePlans] = useState<MaintenancePlan[]>([]);
  const [fieldVisits, setFieldVisits] = useState<FieldVisit[]>([]);
  const [procurement, setProcurement] = useState<ProcurementRequest[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [risks, setRisks] = useState<Risk[]>([]);
  const [automations, setAutomations] = useState<AutomationRule[]>([]);
  const [departmentUnit,setDepartmentUnit] = useState("management");
  const [active, setActive] = useState("overview");
  const [mobileNav, setMobileNav] = useState(false);
  const [topbarPanel, setTopbarPanel] = useState<"notifications" | "settings" | "work" | null>(null);
  const [myWork, setMyWork] = useState<{ items: { kind: "service" | "unit" | "request"; title: string; detail: string; href: string; overdue: boolean }[]; overdue: number } | null>(null);
  const [dueNotifications,setDueNotifications]=useState<{id:string;title:string;body:string;entity_type?:string|null;entity_id?:string|null}[]>([]);
  const [notificationUnread, setNotificationUnread] = useState(false);
  const [search, setSearch] = useState("");
  // Arama her tuşta tüm paneli yeniden çizmesin: listeler ertelenmiş değeri kullanır (kasma önlemi).
  const deferredSearch = useDeferredValue(search);
  const initialHashGiven = useRef(false);
  const [previewProfile, setPreviewProfile] = useState<AccessProfile | null>(null);
  const [viewAsReason, setViewAsReason] = useState("");
  const [platformOrgs, setPlatformOrgs] = useState<{ id: string; name: string; kind: string; members: number }[] | null>(null);
  const [taskFilter, setTaskFilter] = useState("all");
  useEffect(() => {const sync=()=>setTaskFilter(new URLSearchParams(location.hash.replace(/^#/,"")).get("filter")||"all");sync();window.addEventListener("hashchange",sync);window.addEventListener("popstate",sync);return()=>{window.removeEventListener("hashchange",sync);window.removeEventListener("popstate",sync);};}, [active]);
  const [paymentPeriod, setPaymentPeriod] = useState("all");
  const [editingPayment, setEditingPayment] = useState<Payment | null>(null);
  const [modal, setModal] = useState<"payment" | "expense" | "user" | "balance" | "manualDebt" | "rates" | "password" | "company" | "project" | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [serviceHealth, setServiceHealth] = useState<ServiceHealth | null>(null);
  const importRef = useRef<HTMLInputElement>(null);
  const uploadRef = useRef<HTMLInputElement>(null);
  const topbarActionsRef = useRef<HTMLDivElement>(null);

  const loadEpoch = useRef(0);
  const loadAbort = useRef<AbortController | null>(null);
  useEffect(() => () => loadAbort.current?.abort(), []);

  // Veri yükleme. Aynı firmada bir kayıt değişince yalnız o modülün listesi yeniden alınır ve mevcut liste ekranda kalır;
  // önceden her kayıtta 15 uç birden çağrılıyor, bütün listeler bir an boşalıyordu (sayfa zıplıyor ve kasıyordu).
  async function load(targetOrganizationId?: string, only?: string) {
    const epoch = ++loadEpoch.current;
    loadAbort.current?.abort();
    const controller = new AbortController();
    loadAbort.current = controller;
    const signal = controller.signal;
    const requested = targetOrganizationId || organizationId || new URLSearchParams(location.search).get("organizationId") || localStorage.getItem("teksanor_organization") || "";
    const switching = !data || (requested !== "" && requested !== organizationId);
    if (switching) setLoading(true);
    try {
      const headers = requested ? { "X-Organization-Id": requested } : undefined;
      let response = await fetch("/api/dashboard", { cache: "no-store", headers, signal });
      if (epoch !== loadEpoch.current) return;
      // Saklı firma artık erişilebilir değilse (üyelik kapandı, ortak cihaz vb.) seçimi temizle ve bir kez başlıksız dene.
      if (response.status === 403 && requested) {
        forgetOrganization();
        response = await fetch("/api/dashboard", { cache: "no-store", signal });
        if (epoch !== loadEpoch.current) return;
      }
      if (response.status === 401) { goToLogin(); return; }
      if (response.status === 428) { goToMfaSetup(); return; }
      if (!response.ok) throw new Error("Veriler alınamadı.");
      const nextData = await response.json() as DashboardData;
      if (epoch !== loadEpoch.current) return;
      const orgChanged = nextData.organization.id !== organizationId;
      if (orgChanged) {
        setTreasury(null); setFiles([]); setProjects([]); setTasks([]); setWorkOrders([]);
        setAssets([]); setMaintenancePlans([]); setFieldVisits([]); setProcurement([]);
        setCustomers([]); setEmployees([]); setRisks([]); setAutomations([]);
      }
      setData(nextData);
      setOrganizationId(nextData.organization.id);
      // Firma gözünden görünüm kalıcı seçim değildir: bir sonraki girişte kendi firmanız açılır.
      if (!nextData.organization.view_as) rememberOrganization(nextData.organization.id);
      const organizationHeaders = { "X-Organization-Id": nextData.organization.id };
      const mayView = (module: string) => nextData.access?.viewModules?.includes(module) ?? false;
      const sources: [string, string, (body: Record<string, unknown>) => void][] = [
        ["treasury", "/api/treasury", (b) => setTreasury(b as unknown as TreasuryData)],
        ["files", "/api/uploads", (b) => setFiles(b.files as FileItem[])],
        ["projects", "/api/projects", (b) => setProjects(b.projects as Project[])],
        ["tasks", "/api/tasks", (b) => setTasks(b.tasks as Task[])],
        ["work-orders", "/api/work-orders", (b) => setWorkOrders(b.workOrders as WorkOrder[])],
        ["assets", "/api/assets", (b) => setAssets(b.assets as Asset[])],
        ["maintenance", "/api/maintenance", (b) => setMaintenancePlans(b.maintenancePlans as MaintenancePlan[])],
        ["field-visits", "/api/field-visits", (b) => setFieldVisits(b.fieldVisits as FieldVisit[])],
        ["procurement", "/api/procurement", (b) => setProcurement(b.procurement as ProcurementRequest[])],
        ["crm", "/api/customers", (b) => setCustomers(b.customers as Customer[])],
        ["hr", "/api/employees", (b) => setEmployees(b.employees as Employee[])],
        ["risks", "/api/risks", (b) => setRisks(b.risks as Risk[])],
        ["automations", "/api/automations", (b) => setAutomations(b.automations as AutomationRule[])],
      ];
      // Bakım planı ekranı varlık listesini de kullanır.
      const panel=only || new URLSearchParams(window.location.hash.replace(/^#/,"")).get("panel") || active;
      const wanted=new Set(panel==="overview"?["projects","tasks","work-orders","field-visits","procurement","risks"]:panel==="maintenance"?["maintenance","assets"]:[panel]);
      await Promise.all([
        fetch("/api/notifications", { headers: organizationHeaders, cache: "no-store", signal })
          .then(async (r) => { const body = r.ok ? await r.json() : { notifications: [] }; if (epoch === loadEpoch.current) setDueNotifications(body.notifications || []); }).catch(() => { if (epoch === loadEpoch.current && !signal.aborted) setDueNotifications([]); }),
        runLimited(sources.filter(([module]) => mayView(module) && (!wanted || wanted.has(module))), async ([, url, apply]) => {
          const r = await fetch(url, { cache: "no-store", headers: organizationHeaders, signal });
          if (r.ok) { const body = await r.json() as Record<string, unknown>; if (epoch === loadEpoch.current) apply(body); }
        }, 4, signal),
      ]);
    } catch (reason) {
      if (epoch === loadEpoch.current && !signal.aborted) setError(reason instanceof Error ? reason.message : "Bir hata oluştu.");
    } finally {
      if (epoch === loadEpoch.current) setLoading(false);
    }
  }

  useEffect(()=>{if(data && organizationId)void load(organizationId,active);},[active]);

  async function refreshTreasury(targetOrganizationId = organizationId, background = false) {
    if (!targetOrganizationId) return;
    const response = await fetch("/api/treasury", { cache: "no-store", headers: { "X-Organization-Id": targetOrganizationId, ...(background ? { "X-Teksanor-Background": "1" } : {}) } });
    if (response.ok) setTreasury(await response.json() as TreasuryData);
  }

  useEffect(() => { void load(); }, []);

  useEffect(() => {
    let activeRequest = true;
    const check = async () => {
      try {
        const response = await fetch("/api/health", { cache: "no-store" });
        const result = await response.json() as ServiceHealth;
        if (activeRequest) setServiceHealth({ ...result, ok: response.ok && result.ok === true });
      } catch { if (activeRequest) setServiceHealth({ ok: false }); }
    };
    void check();
    const timer = window.setInterval(() => void check(), 120_000);
    return () => { activeRequest = false; window.clearInterval(timer); };
  }, []);

  // T1: firma hesabında hane bütçesi panellerine doğrudan bağlantıyla da gidilmez.
  useEffect(() => { if (data && data.organization.kind !== "personal" && HOUSEHOLD_MODULES.includes(active)) setActive("overview"); }, [data, active]);

  useEffect(() => {
    const validPanels = new Set<string>([...navItems.map((item) => item.id), "admin"]);
    const readPanel = () => {
      const fromState = window.history.state?.teksanorPanel;
      const fromHash = new URLSearchParams(window.location.hash.replace(/^#/, "")).get("panel");
      const next = String(fromState || fromHash || "overview");
      setActive(validPanels.has(next) ? next : "overview");
    };
    const initialHash = new URLSearchParams(window.location.hash.replace(/^#/, "")).get("panel");
    initialHashGiven.current = Boolean(initialHash);
    const initial = initialHash && validPanels.has(initialHash) ? initialHash : "overview";
    window.history.replaceState({ teksanorPanel: initial, teksanorPrevious: null }, "", `#panel=${initial}`);
    setActive(initial);
    window.addEventListener("popstate", readPanel);
    return () => window.removeEventListener("popstate", readPanel);
  }, []);

  const notificationKey = data ? `${data.activity[0]?.id ?? "none"}:${data.attentionCount}` : "";

  useEffect(() => {
    if (!data || !notificationKey) return;
    setNotificationUnread((data.attentionCount > 0 || dueNotifications.length>0) && localStorage.getItem("teksanor_notifications_read") !== notificationKey);
  }, [data, notificationKey, dueNotifications]);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "auto" });
    document.querySelector(".dashboard-main")?.scrollTo({ top: 0, behavior: "auto" });
    setTopbarPanel(null);
  }, [active]);

  useEffect(() => {
    if (!mobileNav) return;
    const previousOverflow = document.body.style.overflow;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMobileNav(false);
    };
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [mobileNav]);

  useEffect(() => {
    if (!topbarPanel) return;
    // pointerdown: fare, dokunmatik ve kalemde aynı çalışır (mousedown, telefonda boş alana dokununca gelmiyordu).
    const closePanel = (event: PointerEvent) => {
      if (!topbarActionsRef.current?.contains(event.target as Node)) setTopbarPanel(null);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setTopbarPanel(null);
    };
    document.addEventListener("pointerdown", closePanel, true);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closePanel, true);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [topbarPanel]);

  useEffect(() => {
    if (active !== "treasury" || !organizationId) return;
    void refreshTreasury(organizationId);
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") void refreshTreasury(organizationId, true);
    };
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void refreshTreasury(organizationId, true); }, 60 * 1000);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [active, organizationId]);

  // Finans özeti görmeyen roller (çalışan, birim yöneticisi, İK, BT) ve henüz dönem özeti
  // olmayan firmalar boş özetle çalışır; panel yalnız veri hiç gelmediyse hata gösterir.
  const latest = data?.summaries.at(-1) ?? EMPTY_SUMMARY;
  const previous = data?.summaries.at(-2);
  const debtChange = latest && previous ? ((latest.total_debt - previous.total_debt) / previous.total_debt) * 100 : 0;
  const filteredPayments = useMemo(() => {
    const term = deferredSearch.toLocaleLowerCase("tr-TR").trim();
    if (!data) return [];
    return data.payments.filter((item) => {
      const matchesPeriod = paymentPeriod === "all" || item.period === paymentPeriod;
      const matchesSearch = !term || `${item.owner_name} ${item.bank_name} ${item.account_name} ${item.important_note ?? ""}`.toLocaleLowerCase("tr-TR").includes(term);
      return matchesPeriod && matchesSearch;
    });
  }, [data, deferredSearch, paymentPeriod]);

  function notify(text: string) {
    setMessage(text);
    window.setTimeout(() => setMessage(""), 3400);
  }

  function navigate(next: string) {
    if (["departments","rd"].includes(next)) { window.location.href = `/birimler?organizationId=${encodeURIComponent(organizationId)}${next==="rd"?"&birim=arge":""}`; return; }
    if (next === "rd") setDepartmentUnit("rd");
    if (next === active) return;
    window.history.pushState({ teksanorPanel: next, teksanorPrevious: active }, "", `#panel=${next}`);
    setActive(next);
  }

  function goBack() {
    if (window.history.state?.teksanorPrevious) window.history.back();
    else navigate("overview");
  }


  // Rol bazlı ana ekran: adres çubuğunda ekran belirtilmemişse, oturum başına bir kez kişinin rolüne göre açılır
  // (teknisyen → Servis masası, finans → Ödemeler, İK → İK birimi, BT → BT birimi …).
  useEffect(() => {
    const profile = data?.access?.profile as AccessProfile | undefined;
    if (!profile || initialHashGiven.current || data?.organization.view_as) return;
    let applied = false;
    try { applied = sessionStorage.getItem("teksanor_home_applied") === "1"; sessionStorage.setItem("teksanor_home_applied", "1"); } catch { applied = true; }
    if (applied) return;
    const home = homeFor(profile, data?.access?.department);
    if (home === "#panel=overview") return;
    if (home.startsWith("#panel=")) { const target = home.slice(7); window.history.replaceState({ teksanorPanel: target, teksanorPrevious: null }, "", home); window.setTimeout(() => setActive(target), 0); }
    else window.location.replace(home);
  }, [data?.access?.profile, data?.access?.department, data?.organization.view_as]);

  // Platform yöneticisi: firmaları listele ve seçileni salt okunur aç.
  async function openPlatform() {
    setTopbarPanel(null);
    const response = await fetch("/api/organizations", { cache: "no-store" });
    const body = await response.json().catch(() => ({})) as { organizations?: { id: string; name: string; kind: string; members: number }[]; error?: string };
    if (!response.ok) { setError(body.error || "Firma listesi alınamadı."); return; }
    setPlatformOrgs(body.organizations ?? []);
  }
  async function startViewAs(id: string) {
    const reason = viewAsReason.trim();
    if (reason.length < 5) { setError("Firma gözünden görmek için kısa bir gerekçe yazın (ör. destek talebi numarası)."); return; }
    const response = await fetch("/api/organizations/view-as", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ organizationId: id, reason }) });
    const body = await response.json().catch(() => ({})) as { error?: string };
    if (!response.ok) { setError(body.error || "Firma görünümü açılamadı."); return; }
    setPlatformOrgs(null); setViewAsReason("");
    await load(id);
    navigate("overview");
  }
  async function exitViewAs() {
    await fetch("/api/organizations/view-as", { method: "DELETE" }).catch(() => undefined);
    const own = data?.organizations[0]?.id;
    setPlatformOrgs(null);
    await load(own);
    navigate("overview");
  }

  async function logout() {
    await signOut();
  }

  // İşlerim sayacı: firma değişince bir kez, sonra 2 dakikada bir (sekme görünürken) güncellenir.
  useEffect(() => {
    if (!organizationId) return;
    void loadMyWork(organizationId);
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void loadMyWork(organizationId); }, 120000);
    return () => window.clearInterval(timer);
  }, [organizationId]); // eslint-disable-line react-hooks/exhaustive-deps
  async function loadMyWork(orgId = organizationId) {
    if (!orgId) return;
    try {
      const response = await fetch("/api/my-work", { headers: { "X-Organization-Id": orgId, "X-Teksanor-Background": "1" }, cache: "no-store" });
      if (response.ok) setMyWork(await response.json());
    } catch { /* liste bir sonraki açılışta yeniden denenir */ }
  }
  function toggleWork() {
    setTopbarPanel((value) => value === "work" ? null : "work");
    void loadMyWork();
  }
  function toggleNotifications() {
    setTopbarPanel((value) => value === "notifications" ? null : "notifications");
    if (notificationKey) localStorage.setItem("teksanor_notifications_read", notificationKey);
    setNotificationUnread(false);
  }

  async function remove(id: string) {
    if (!window.confirm("Bu kaydı kalıcı olarak silmek istediğinizden emin misiniz?")) return;
    const response = await fetch(`/api/payments/${id}`, { method: "DELETE", headers: { "X-Organization-Id": organizationId } });
    if (response.ok) { notify("Kayıt silindi."); await load(organizationId, "payments"); }
  }

  async function importExcel(file: File) {
    setError("");
    try {
      const fileName = file.name.toLocaleLowerCase("tr-TR");
      if (!fileName.endsWith(".xlsx") && !fileName.endsWith(".csv") && file.type !== "text/csv") {
        throw new Error("Yalnızca .xlsx veya .csv biçimindeki dosyalar içe aktarılabilir.");
      }
      if (file.size > 5 * 1024 * 1024) throw new Error("Excel dosyası güvenli aktarım sınırını aşıyor.");
      let rows: Record<string, unknown>[] = [];
      if (fileName.endsWith(".csv") || file.type === "text/csv") {
        const text = await file.text();
        const lines = text.split(/\r?\n/).filter((line) => line.trim());
        const delimiter = (lines[0]?.match(/;/g)?.length ?? 0) >= (lines[0]?.match(/,/g)?.length ?? 0) ? ";" : ",";
        const headers = (lines.shift() ?? "").split(delimiter).map((item) => item.trim());
        rows = lines.map((line) => Object.fromEntries(line.split(delimiter).map((cell, index) => [headers[index] || `Kolon ${index + 1}`, cell.trim()])));
      } else {
        // Use ExcelJS's browser bundle so the Cloudflare Worker build does not
        // pull Node-only modules such as fs, crypto and stream into the runtime.
        // @ts-expect-error ExcelJS does not publish declarations for this browser bundle.
        const ExcelModule = await import("exceljs/dist/exceljs.min.js") as any;
        const WorkbookCtor = ExcelModule.Workbook ?? ExcelModule.default?.Workbook;
        if (!WorkbookCtor) throw new Error("Excel okuma kütüphanesi yüklenemedi.");
        const workbook = new WorkbookCtor();
        await workbook.xlsx.load(await file.arrayBuffer());
        const sheet = workbook.worksheets[0];
        if (!sheet) throw new Error("Excel dosyasında okunabilir sayfa bulunamadı.");
        const headers: string[] = [];
        sheet.getRow(1).eachCell((cell: import("exceljs").Cell, colNumber: number) => { headers[colNumber - 1] = String(cell.value ?? `Kolon ${colNumber}`).trim(); });
        sheet.eachRow((row: import("exceljs").Row, rowNumber: number) => {
          if (rowNumber === 1) return;
          const record: Record<string, unknown> = {};
          headers.forEach((header, index) => { record[header] = row.getCell(index + 1).value ?? ""; });
          if (Object.values(record).some((value) => String(value ?? "").trim())) rows.push(record);
        });
      }
      if (!rows.length) throw new Error("Dosyada okunabilir satır bulunamadı.");
      if (rows.length > 100) notify("İlk 100 satır aktarılacak; büyük dosyalar için parça parça yükleyin.");
      let created = 0;
      const rejected: string[] = [];
      for (const [index, row] of rows.slice(0, 100).entries()) {
        const payload = paymentImportPayload(row, latest.period || "Temmuz - Ağustos 2026");
        const response = await fetch("/api/payments", { method: "POST", headers: { "Content-Type": "application/json", "X-Organization-Id": organizationId }, body: JSON.stringify(payload) });
        if (response.ok) created += 1;
        else {
          const result = await response.json().catch(() => ({})) as { error?: string };
          rejected.push(`${index + 1}. kayıt: ${result.error ?? "kaydedilemedi"}`);
        }
      }
      if (rejected.length) setError(`${rejected.length} satır aktarılmadı. ${rejected.slice(0, 3).join(" · ")}${rejected.length > 3 ? " …" : ""}`);
      notify(`${created} satır sisteme eklendi veya güncellendi.`);
      await load(organizationId, "payments");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Excel/CSV aktarımı başarısız oldu.");
    } finally {
      if (importRef.current) importRef.current.value = "";
    }
  }

  // Ekrandaki listeyi Excel'e indirir (her liste ekranında başlıktaki "Excel'e indir" düğmesi).
  function exportRows() {
    const sets = {
      projects, tasks, "work-orders": workOrders, assets, maintenance: maintenancePlans, "field-visits": fieldVisits,
      procurement, crm: customers, hr: employees, risks, payments: filteredPayments, expenses: data?.expenses ?? [],
    } as unknown as Record<string, Record<string, unknown>[]>;
    return filterList(sets[active] ?? [], active, deferredSearch, taskFilter);
  }
  async function exportList() {
    const rows = exportRows();
    if (!rows.length) { setError("Bu ekranda indirilecek kayıt yok."); return; }
    try {
      // @ts-expect-error ExcelJS does not publish declarations for this browser bundle.
      const ExcelJS = await import("exceljs/dist/exceljs.min.js");
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet(PANEL_TITLES[active]?.[0]?.slice(0, 30) || "Liste");
      const hidden = new Set(["id", "organization_id", "created_by", "password_hash", "password_salt", "data"]);
      const keys = Object.keys(rows[0]).filter((k) => !hidden.has(k) && !k.endsWith("_id"));
      sheet.columns = keys.map((k) => ({ header: COLUMN_LABELS[k] ?? k.replace(/_/g, " "), key: k, width: Math.min(40, Math.max(12, (COLUMN_LABELS[k] ?? k).length + 4)) }));
      rows.forEach((row) => sheet.addRow(Object.fromEntries(keys.map((k) => [k, (["status", "priority", "order_type", "employment_type", "payment_status"].includes(k) ? STATUS_LABELS[String(row[k])] : undefined) ?? row[k] ?? ""]))));
      sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
      sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF12355B" } };
      sheet.views = [{ state: "frozen", ySplit: 1 }];
      const scope = listScope(active, search, taskFilter, paymentPeriod, STATUS_LABELS);
      const info = workbook.addWorksheet("Kapsam");
      info.columns = [{ header: "Bilgi", key: "k", width: 22 }, { header: "Değer", key: "v", width: 60 }];
      info.addRows([{ k: "Ekran", v: PANEL_TITLES[active]?.[0] ?? active }, { k: "İndirme zamanı", v: new Date().toLocaleString("tr-TR") }, { k: "Kayıt sayısı", v: rows.length }, { k: "Uygulanan filtre", v: scope || "Yok (ekrandaki tüm kayıtlar)" }]);
      downloadBlob(new Blob([await workbook.xlsx.writeBuffer()], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), `teksanor-${active}-${new Date().toISOString().slice(0, 10)}.xlsx`);
      notify(`${rows.length} kayıt Excel dosyası olarak indirildi.`);
    } catch { setError("Excel dosyası hazırlanamadı. Sayfayı yenileyip tekrar deneyin."); }
  }

  async function exportExcel() {
    if (!data) return;
    // @ts-expect-error ExcelJS does not publish declarations for this browser bundle.
    const ExcelJS = await import("exceljs/dist/exceljs.min.js");
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Ödemeler ve Borçlar");
    sheet.columns = [
      ["Dönem", 22], ["Kişi", 20], ["Banka", 18], ["Hesap", 24], ["Toplam Limit", 16],
      ["Toplam Borç", 16], ["Ödenen Tutar", 16], ["Kalan Borç", 16], ["Aylık Ödeme", 16],
      ["Asgari Ödeme", 16], ["Ödeme Durumu", 16], ["Son Ödeme", 15], ["Ödendiği Tarih", 15], ["Not", 32],
    ].map(([header, width]) => ({ header: String(header), key: String(header), width: Number(width) }));
    filteredPayments.forEach((item) => sheet.addRow({
      Dönem: item.period, Kişi: item.owner_name, Banka: item.bank_name, Hesap: item.account_name,
      "Toplam Limit": item.total_limit, "Toplam Borç": item.total_debt, "Ödenen Tutar": item.paid_amount,
      "Kalan Borç": Math.max(item.total_debt - item.paid_amount, 0), "Aylık Ödeme": item.monthly_payment,
      "Asgari Ödeme": item.minimum_payment, "Ödeme Durumu": item.payment_status, "Son Ödeme": item.due_date ?? "",
      "Ödendiği Tarih": item.paid_at ?? "", Not: item.important_note ?? "",
    }));
    sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF12355B" } };
    sheet.autoFilter = { from: "A1", to: "N1" };
    const buffer = await workbook.xlsx.writeBuffer();
    downloadBlob(new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), `teksanor-odemeler-${paymentPeriod === "all" ? "tum-donemler" : paymentPeriod}.xlsx`);
  }

  async function uploadFile(file: File) {
    const form = new FormData();
    form.append("file", file);
    const response = await fetch("/api/uploads", { method: "POST", headers: { "X-Organization-Id": organizationId }, body: form });
    const result = await response.json() as { error?: string };
    if (!response.ok) { setError(result.error ?? "Dosya yüklenemedi."); return; }
    notify("Dosya güvenli alana yüklendi.");
    await load(organizationId, "files");
  }

  if (loading && !data) return <LoadingScreen />;
  if (!data) return <div className="fatal-state"><AlertTriangle /><h1>Panel açılamadı</h1><p>{error || "Lütfen daha sonra tekrar deneyin."}</p><button onClick={() => void load()}>Tekrar dene</button></div>;

  const canManage = !data.organization.view_as && (data.user.role === "admin" || ["owner", "admin"].includes(data.organization.membership_role));
  const roleLabel = data.access?.label || "Kullanıcı";
  // Rol önizlemesi: yönetici "teknisyen / finans … bu paneli nasıl görüyor?" diye bakabilir (yalnız menü ve ana ekran değişir).
  const viewModules: readonly string[] = previewProfile ? accessRules[previewProfile].view : (data.access?.viewModules ?? []);
  const effectiveProfile = previewProfile ?? data.access?.profile ?? "employee";
  // T1: hane bütçesi ekranları (altın, ziynet, KMH, kart borcu) yalnız eski kişisel hesaplarda görünür; firma hesabında gizlidir.
  const householdHidden = data.organization.kind !== "personal";
  const visibleNavigation = navItems.filter((item) => !["departments","rd"].includes(item.id)).filter((item) => !(householdHidden && HOUSEHOLD_MODULES.includes(item.id))).filter((item) => viewModules.includes(item.id === "rd" ? "projects" : item.id));
  const viewAs = Boolean(data.organization.view_as);
  const canSee = (id: string) => visibleNavigation.some((item) => item.id === id);
  const MENU = mainMenu(canSee);
  const MORE_IDS: string[] = otherModules(data.profile?.sector, canSee);

  return (
    <div className="dashboard-shell">
      <aside className={`dashboard-sidebar ${mobileNav ? "open" : ""}`}>
        <div className="sidebar-brand">
          {active !== "overview" && <button type="button" className="sidebar-panel-back" onClick={goBack} title="Önceki bölüme dön" aria-label="Önceki bölüme dön"><ArrowLeft size={20} /></button>}
          <a className="sidebar-home" href="/panel" aria-label="Panel ana ekranı"><img src="/assets/teksanor-logo.webp" alt="Teksanor" decoding="async" /></a>
          <button type="button" className="mobile-close" onClick={() => setMobileNav(false)} aria-label="Menüyü kapat"><X size={19} /></button>
        </div>
        <div className="sidebar-context">
          <span>Çalışma alanı</span>
          <select aria-label="Çalışma alanı seç" value={organizationId} onChange={(event) => void load(event.target.value)}>
            {data.organizations.map((organization) => <option key={organization.id} value={organization.id}>{organization.name}</option>)}
          </select>
          <small>{data.organization.kind === "business" ? "Firma hesabı" : "Bireysel hesap"} · {data.organization.subscription_status === "trialing" ? "Deneme planı" : data.organization.plan}</small>
        </div>
        <nav className="sidebar-nav" aria-label="Ana menü">
          {MENU.map((m) => {
            const Icon = MENU_ICONS[m.key] ?? LayoutDashboard;
            if (m.href) return <a key={m.key} className="nav-link" href={m.href} onClick={() => setMobileNav(false)}><Icon size={18} /><span>{m.label}</span></a>;
            const items = visibleNavigation.filter((item) => m.ids.includes(item.id));
            const on = m.ids.includes(active);
            return <button key={m.key} className={on ? "active" : ""} aria-current={on ? "page" : undefined} onClick={() => { navigate(on ? active : items[0].id); setMobileNav(false); }}><Icon size={18} /><span>{m.label}</span>{m.key === "money" && data.attentionCount > 0 && <em>{data.attentionCount}</em>}</button>;
          })}
          <details className="nav-more" open={MORE_IDS.includes(active) || active === "admin"}>
            <summary><MoreHorizontal size={18} /><span>Diğer</span></summary>
            {visibleNavigation.filter((item) => MORE_IDS.includes(item.id)).map(({ id, label, icon: Icon }) => (
              <button key={id} className={active === id ? "active" : ""} onClick={() => { navigate(id); setMobileNav(false); }}><Icon size={18} /><span>{label}</span></button>
            ))}
            {viewModules.includes("work-orders") && <a className="nav-link" href={organizationId ? `/servis?organizationId=${encodeURIComponent(organizationId)}` : "/servis"}><Wrench size={18} /><span>Servis Masası</span></a>}
            {viewModules.includes("payments") && <a className="nav-link" href={organizationId ? `/hakedis?organizationId=${encodeURIComponent(organizationId)}` : "/hakedis"}><FileSpreadsheet size={18} /><span>Hak Ediş &amp; Yeşil Defter</span></a>}
            <a className="nav-link" href={organizationId ? `/birimler?organizationId=${encodeURIComponent(organizationId)}` : "/birimler"}><Building2 size={18} /><span>Departman Akışları</span></a>
            {viewModules.includes("work-orders") && ["owner", "company_admin", "ceo", "manager"].includes(effectiveProfile) && <>
              <a className="nav-link" href={organizationId ? `/servis/sablonlar?organizationId=${encodeURIComponent(organizationId)}` : "/servis/sablonlar"}><CheckSquare size={18} /><span>Form Şablonları</span></a>
              <a className="nav-link" href={organizationId ? `/servis/akis?organizationId=${encodeURIComponent(organizationId)}` : "/servis/akis"}><Workflow size={18} /><span>Akış Editörü</span></a>
            </>}
            {(canManage || data.user.role === "admin") && !viewAs && <>
              <a className="nav-link" href={organizationId ? `/kullanicilar?organizationId=${encodeURIComponent(organizationId)}` : "/kullanicilar"}><Users size={18} /><span>Kullanıcılar &amp; Yetki</span></a>
              <a className="nav-link" href={organizationId ? `/veri-yonetimi?organizationId=${encodeURIComponent(organizationId)}` : "/veri-yonetimi"}><ShieldCheck size={18} /><span>Veri Yönetimi / KVKK</span></a>
              <button className={active === "admin" ? "active" : ""} onClick={() => { navigate("admin"); setMobileNav(false); }}><Shield size={18} /><span>Yönetim merkezi</span></button>
            </>}
          </details>
        </nav>
        <div className="sidebar-security"><ShieldCheck size={19} /><span><b>Güvenli çalışma alanı</b>Finansal veriler şifreli oturumla korunur.</span></div>
        <div className="sidebar-user"><div>{data.user.fullName.split(" ").map((item) => item[0]).join("").slice(0, 2)}</div><span><b>{data.user.fullName}</b><small>{data.user.username} · {roleLabel}</small></span><button type="button" onClick={logout} title="Çıkış yap" aria-label="Çıkış yap"><LogOut size={17} /></button></div>
      </aside>
      {mobileNav && <button type="button" className="sidebar-backdrop" onClick={() => setMobileNav(false)} aria-label="Menüyü kapat" />}

      <main id="main-content" tabIndex={-1} className="dashboard-main">
        <header className="dashboard-topbar">
          <button type="button" className="mobile-menu" onClick={() => setMobileNav(true)} aria-label="Menüyü aç"><Menu size={21} /></button>
          {active !== "overview" && <button type="button" className="mobile-panel-back" onClick={goBack} aria-label="Önceki bölüme dön"><ArrowLeft size={21} /></button>}
          <div className="topbar-search"><Search size={17} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Kayıt ara..." aria-label="Kayıt ara" /></div>
          {(["owner", "company_admin"].includes(data.access?.profile || "") || data.user.role === "admin") && !viewAs && <label className="preview-select"><span className="sr-only">Rol gözünden önizle</span><select aria-label="Rol gözünden önizle" value={previewProfile ?? ""} onChange={(event) => { const next = (event.target.value || null) as AccessProfile | null; setPreviewProfile(next); const home = homeFor(next ?? ((data.access?.profile ?? "owner") as AccessProfile), data.access?.department); if (home.startsWith("#panel=")) navigate(home.slice(7)); }}><option value="">Kendi görünümüm</option>{(Object.keys(accessRules) as AccessProfile[]).filter((key) => key !== "owner" && key !== "company_admin").map((key) => <option key={key} value={key}>{accessRules[key].label} gözünden</option>)}</select></label>}
          <div className={`live-service-state ${serviceHealth?.ok ? "healthy" : serviceHealth ? "attention" : "checking"}`} title={serviceHealth?.ok ? (serviceHealth.capabilities?.storage === "disabled" ? "Veritabanı ve şema hazır. Nesne depolama bağlantısı yapılandırılmadı." : "Veritabanı, şema ve dosya alanı hazır") : "Bir servis bağımlılığı kontrol bekliyor"}><i /><span>{serviceHealth?.ok ? "Sistem hazır" : serviceHealth ? "Servis kontrolü" : "Kontrol ediliyor"}</span></div>
          <div className="topbar-actions" ref={topbarActionsRef}>
            <button type="button" className={`work-button ${topbarPanel === "work" ? "active" : ""}`} title="Bana ve birimime yönlendirilen işler" aria-label="İşlerimi aç" aria-expanded={topbarPanel === "work"} onClick={toggleWork}><Inbox size={19} /><span className="work-label">İşlerim</span>{myWork && myWork.items.length > 0 && <em className={myWork.overdue ? "late" : ""}>{myWork.items.length}</em>}</button>
            <button type="button" className={topbarPanel === "notifications" ? "active" : ""} title="Bildirimler" aria-label="Bildirimleri aç" aria-expanded={topbarPanel === "notifications"} onClick={toggleNotifications}><Bell size={19} />{notificationUnread && <i />}</button>
            <button type="button" className={topbarPanel === "settings" ? "active" : ""} title="Ayarlar" aria-label="Ayarları aç" aria-expanded={topbarPanel === "settings"} onClick={() => setTopbarPanel((value) => value === "settings" ? null : "settings")}><Settings size={19} /></button>
            {topbarPanel === "work" && <div className="topbar-popover work-popover">
              <div className="popover-head"><div><span>Size yönlendirilenler</span><b>İşlerim</b></div><button type="button" onClick={() => setTopbarPanel(null)} aria-label="İşlerimi kapat"><X size={17} /></button></div>
              {!myWork ? <p className="work-empty">Yükleniyor…</p> : myWork.items.length === 0 ? <p className="work-empty">Size veya biriminize bekleyen iş yok.</p> : <ul className="work-list">{myWork.items.map((item) => <li key={item.href}><a href={item.href} className={item.overdue ? "late" : ""}><i className={`work-kind ${item.kind}`} aria-hidden="true" /><span><b>{item.title}</b><small>{item.kind === "service" ? "Servis · " : item.kind === "unit" ? "Birim kuyruğu · " : "Talebim · "}{item.detail}{item.overdue ? " · Gecikti" : ""}</small></span></a></li>)}</ul>}
              <div className="work-foot"><a href="/servis">Servis masası</a><a href="/birimler">Birimler</a></div>
            </div>}
            {topbarPanel === "notifications" && <div className="topbar-popover notification-popover">
              <div className="popover-head"><div><span>Bildirim merkezi</span><b>Güncel durum</b></div><button type="button" onClick={() => setTopbarPanel(null)} aria-label="Bildirimleri kapat"><X size={17} /></button></div>
              <div className="notification-summary"><ShieldCheck size={19} /><span><b>Güvenli oturum açık</b><small>Buradaki durum sistem sağlığı değil, yalnızca mevcut oturum bilgisidir.</small></span></div>
              {dueNotifications.map(n=><a href={notificationHref(n.entity_type, n.entity_id)} className="notification-row" key={n.id}><span className="notification-mark warning"/><span><b>{n.title}</b><small>{n.body}</small></span></a>)}
              {data.attentionCount > 0 ? <button type="button" className="notification-row" onClick={() => { navigate("payments"); setTopbarPanel(null); }}><span className="notification-mark warning" /><span><b>{data.attentionCount} finansal kayıt takip bekliyor</b><small>Ödemeler ve borçlar bölümünü açın.</small></span><ArrowRight size={16} /></button> : dueNotifications.length===0 ? <div className="notification-empty"><Check size={20} /><span><b>Bekleyen önemli bildirim yok</b><small>Yeni gelişmeler burada gösterilecek.</small></span></div> : null}
              {data.activity.slice(0, 2).map((item) => <div className="notification-row static" key={item.id}><span className="notification-mark" /><span><b>{item.details || "Çalışma alanında işlem yapıldı"}</b><small>{new Date(item.created_at).toLocaleString("tr-TR")}</small></span></div>)}
            </div>}
            {topbarPanel === "settings" && <div className="topbar-popover settings-popover">
              <div className="popover-head"><div><span>Hesap ve çalışma alanı</span><b>Ayarlar</b></div><button type="button" onClick={() => setTopbarPanel(null)} aria-label="Ayarları kapat"><X size={17} /></button></div>
              <div className="settings-profile"><div>{data.user.fullName.split(" ").map((item) => item[0]).join("").slice(0, 2)}</div><span><b>{data.user.fullName}</b><small>{data.organization.name} · {roleLabel}</small></span></div>
              {canManage && <button type="button" className="settings-row" onClick={() => { navigate("admin"); setTopbarPanel(null); }}><Users size={18} /><span><b>Yönetim merkezi</b><small>Ekip erişimlerini güvenle yönetin</small></span><ArrowRight size={16} /></button>}
              <button type="button" className="settings-row" onClick={() => { window.location.href = "/hesap-guvenligi"; }}><ShieldCheck size={18} /><span><b>Hesap güvenliği</b><small>İsteğe bağlı iki aşamalı doğrulama ve kurtarma kodları</small></span><ArrowRight size={16} /></button>
              <button type="button" className="settings-row" onClick={() => { setModal("password"); setTopbarPanel(null); }}><KeyRound size={18} /><span><b>Parolayı değiştir</b><small>Hesabınızın giriş parolasını yenileyin</small></span><ArrowRight size={16} /></button>
              <button type="button" className="settings-row danger" onClick={logout}><LogOut size={18} /><span><b>Güvenli çıkış</b><small>Yalnızca bu seçenek oturumu kapatır</small></span></button>
            </div>}
          </div>
        </header>
        <AttentionStrip organizationId={organizationId} revision={data}/>

        <div className="dashboard-content">
          {error && <div className="panel-alert error"><AlertTriangle size={17} />{error}<button type="button" onClick={() => setError("")} aria-label="Uyarıyı kapat"><X size={16} /></button></div>}
          {message && <div className="panel-alert success"><Check size={17} />{message}</div>}
          {viewAs && <div className="view-as-banner" role="status"><span><b>Firma gözünden görünüm</b> · {data.organization.name} · salt okunur. Değişiklik yapılamaz; bu görüntüleme denetim kaydına yazıldı.</span><button type="button" onClick={() => void exitViewAs()}>Kendi panelime dön</button></div>}
          {previewProfile && !viewAs && <div className="view-as-banner preview" role="status"><span><b>Önizleme:</b> {accessRules[previewProfile].label} gözünden menü ve ana ekran. Veriler sizin yetkinizle gösteriliyor.</span><button type="button" onClick={() => setPreviewProfile(null)}>Önizlemeyi kapat</button></div>}
          <PageHeader active={active} period={latest.period} organization={data.organization} onBack={goBack} onNew={() => { setEditingPayment(null); setModal(active === "projects" ? "project" : active === "expenses" ? "expense" : "payment"); }} onImport={() => importRef.current?.click()} onExport={() => void exportList()} exportCount={exportRows().length} canAdd={["financial", "payments", "expenses", "projects"].includes(active)} />
          <ScreenHelpBox key={active} screen={active} />
          {(() => { const m = MENU.find((x) => x.ids.includes(active)); const tabs = m ? visibleNavigation.filter((item) => m.ids.includes(item.id)) : []; return tabs.length > 1 ? <nav className="section-tabs" aria-label={`${m!.label} bölümleri`}>{tabs.map((t) => <button key={t.id} type="button" className={active === t.id ? "on" : ""} aria-current={active === t.id ? "page" : undefined} onClick={() => navigate(t.id)}>{TAB_LABELS[t.id] ?? t.label}</button>)}{m!.key === "work" && viewModules.includes("work-orders") && <a href="/servis">Servis masası →</a>}{m!.key === "money" && viewModules.includes("payments") && <a href="/hakedis">Hak edişler →</a>}</nav> : null; })()}
          <input ref={importRef} hidden type="file" accept=".xlsx,.csv" onChange={(event) => event.target.files?.[0] && void importExcel(event.target.files[0])} />

          {active === "overview" && <CompanyHome data={data} organizationId={organizationId} canManage={canManage} projects={projects} tasks={tasks} workOrders={workOrders} fieldVisits={fieldVisits} procurement={procurement} risks={risks} onNavigate={navigate} />}
          {(active === "departments" || active === "rd") && <DepartmentWorkspace key={`${organizationId}:${departmentUnit}`} organizationId={organizationId} initialUnit={active === "rd" ? "rd" : departmentUnit} viewModules={data.access?.viewModules||[]} editModules={data.access?.editModules||[]} userId={data.user.id} />}
          {active === "projects" && <ProjectsView projects={projects} onAdd={() => setModal("project")} />}

          {active === "tasks" && <TasksView onFilterChange={setTaskFilter} items={tasks} organizationId={organizationId} onReload={() => load(organizationId, "tasks")} notify={notify} search={deferredSearch} />}
          {active === "work-orders" && <WorkOrdersView items={workOrders} organizationId={organizationId} onReload={() => load(organizationId, "work-orders")} notify={notify} search={deferredSearch} />}
          {active === "assets" && <AssetsView items={assets} organizationId={organizationId} reload={() => load(organizationId, "assets")} notify={notify} search={deferredSearch} />}
          {active === "maintenance" && <MaintenanceView items={maintenancePlans} assets={assets} organizationId={organizationId} reload={() => load(organizationId, "maintenance")} notify={notify} search={deferredSearch} />}
          {active === "field-visits" && <FieldVisitsView items={fieldVisits} organizationId={organizationId} onReload={() => load(organizationId, "field-visits")} notify={notify} search={deferredSearch} />}
          {active === "procurement" && <ProcurementView items={procurement} organizationId={organizationId} onReload={() => load(organizationId, "procurement")} notify={notify} search={deferredSearch} />}
          {active === "crm" && <CrmView items={customers} organizationId={organizationId} onReload={() => load(organizationId, "crm")} notify={notify} search={deferredSearch} />}
          {active === "hr" && <HrView items={employees} organizationId={organizationId} onReload={() => load(organizationId, "hr")} notify={notify} search={deferredSearch} />}
          {active === "risks" && <RisksView items={risks} organizationId={organizationId} onReload={() => load(organizationId, "risks")} notify={notify} search={deferredSearch} />}
          {active === "automations" && <AutomationsView items={automations} organizationId={organizationId} onReload={() => load(organizationId, "automations")} notify={notify} />}
          {active === "agents" && <AgentWorkforceView agents={agentCatalog} organizationId={organizationId} notify={notify} />}

          {active === "financial" && <FinancialOverview data={data} latest={latest} previous={previous} debtChange={debtChange} payments={filteredPayments} canManage={canManage} onDelete={remove} onNavigate={navigate} />}
          {active === "payments" && <PaymentsView payments={filteredPayments} periods={[...new Set(data.payments.map((item) => item.period))]} selectedPeriod={paymentPeriod} onPeriodChange={setPaymentPeriod} organizationId={organizationId} isAdmin={canManage} onNew={() => { setEditingPayment(null); setModal("payment"); }} onExport={() => void exportExcel()} onSaved={async () => { notify("Satır kaydedildi; aylık özet ve raporlar yenilendi."); await load(organizationId, "payments"); }} onNavigate={navigate} onDelete={remove} />}
          {active === "expenses" && <ExpensesView expenses={data.expenses} latest={latest} />}
          {active === "treasury" && treasury && <TreasuryView data={treasury} onBalance={() => setModal("balance")} onDebt={() => setModal("manualDebt")} />}
          {active === "reports" && <ReportsView summaries={data.summaries} />}
          {active === "files" && <><p className="muted">{serviceHealth?.capabilities?.storage === "disabled" ? "Nesne depolama bağlantısı henüz yapılandırılmadı; diğer modüller kullanılabilir." : "Dosya depolama bağlantısı sağlık kontrolünden doğrulanır."}</p><FilesView files={files} organizationId={organizationId} onUpload={() => serviceHealth?.capabilities?.storage === "available" ? uploadRef.current?.click() : notify("Dosya yükleme şu anda kullanılamıyor; depolama bağlantısı hazır değil.")} /></>}
          {active === "company" && <CompanyView organization={data.organization} profile={data.profile} organizationId={organizationId} canManage={canManage} onEdit={() => setModal("company")} onReload={async (msg) => { notify(msg); await load(organizationId, "company"); }} onError={setError} />}
          {active === "users" && canManage && <UsersView onAdd={() => setModal("user")} />}
          {active === "admin" && (canManage || data.user.role === "admin") && !viewAs && <AdminCenter
            canManage={canManage} platformAdmin={data.user.role === "admin"} organizationName={data.organization.name}
            onAddUser={() => setModal("user")} onOpenPlatform={() => void openPlatform()}
            platform={platformOrgs && <section className="platform-orgs" aria-label="Firmalar">
            <div className="platform-orgs-head"><b>Firmalar</b><span>Seçtiğiniz firmanın panelini 60 dakika salt okunur açarsınız; gerekçe denetim kaydına yazılır.</span></div>
            <label className="platform-orgs-reason"><span>Gerekçe <b className="field-star" aria-hidden="true">*</b></span><input required aria-required="true" value={viewAsReason} onChange={(event) => setViewAsReason(event.target.value)} maxLength={200} placeholder="Örn. Destek talebi #123" /></label>
            <ul>{platformOrgs.map((org) => <li key={org.id}><span><b>{org.name}</b><small>{org.kind === "business" ? "Firma" : "Bireysel"} · {org.members} kullanıcı</small></span><button type="button" className="outline-button" onClick={() => void startViewAs(org.id)}>Gözünden gör</button></li>)}</ul>
          </section>} />}
          <input ref={uploadRef} hidden type="file" accept="image/png,image/jpeg,image/webp,application/pdf,.xlsx,.csv" onChange={(event) => event.target.files?.[0] && void uploadFile(event.target.files[0])} />
        </div>
      </main>

      {modal && <EntryModal type={modal} latestPeriod={latest.period} payment={editingPayment} treasury={treasury} profile={data.profile} organizationId={organizationId} close={() => { setModal(null); setEditingPayment(null); }} complete={async (text) => { const kind = modal; setModal(null); setEditingPayment(null); notify(text); await load(organizationId, kind === "project" ? "projects" : ["balance", "manualDebt", "rates"].includes(kind) ? "treasury" : "payments"); }} setError={setError} />}
    </div>
  );
}

const EXPORTABLE = new Set(["projects", "tasks", "work-orders", "assets", "maintenance", "field-visits", "procurement", "crm", "hr", "risks", "payments", "expenses"]);
const PANEL_TITLES: Record<string, [string]> = { projects: ["Projeler"], tasks: ["Görevler"], "work-orders": ["İş emirleri"], assets: ["Varlıklar"], maintenance: ["Bakım planları"], "field-visits": ["Saha ziyaretleri"], procurement: ["Satın alma"], crm: ["Müşteriler"], hr: ["Çalışanlar"], risks: ["Riskler"], payments: ["Ödemeler"], expenses: ["Giderler"] };
const COLUMN_LABELS: Record<string, string> = {
  title: "Başlık", name: "Ad", full_name: "Ad soyad", status: "Durum", priority: "Öncelik", department: "Birim", due_date: "Son tarih", start_date: "Başlangıç", target_date: "Hedef tarih",
  assignee_name: "Sorumlu", owner_name: "Sorumlu", customer_name: "Müşteri", company_name: "Firma", email: "E-posta", phone: "Telefon", address: "Adres", location: "Konum", description: "Açıklama",
  created_at: "Oluşturma", updated_at: "Güncelleme", order_number: "İş no", order_type: "Tür", scheduled_date: "Plan tarihi", asset_code: "Kod", category: "Kategori", budget: "Bütçe", progress: "İlerleme (%)",
  quantity: "Miktar", unit_price: "Birim fiyat", total_price: "Toplam", supplier_name: "Tedarikçi", request_number: "Talep no", title_text: "Başlık", sector: "Sektör", total_value: "Toplam değer",
  likelihood: "Olasılık", impact: "Etki", mitigation_plan: "Önlem planı", review_date: "Gözden geçirme", employment_type: "Çalışma şekli", amount: "Tutar", period: "Dönem", bank_name: "Banka",
  account_name: "Hesap", total_debt: "Toplam borç", paid_amount: "Ödenen", monthly_payment: "Aylık ödeme", payment_status: "Ödeme durumu", next_due_date: "Sonraki tarih", frequency_type: "Sıklık",
};
const STATUS_LABELS: Record<string, string> = { repair: "Onarım", installation: "Kurulum", maintenance: "Bakım", inspection: "Keşif", full_time: "Tam zamanlı", part_time: "Yarı zamanlı", intern: "Stajyer", contractor: "Sözleşmeli", lead: "Aday", prospect: "Potansiyel", identified: "Belirlendi", mitigating: "Önlem alınıyor", medium: "Orta", open: "Açık", in_progress: "Sürüyor", done: "Tamamlandı", completed: "Tamamlandı", cancelled: "İptal", active: "Aktif", planning: "Planlama", on_hold: "Beklemede", pending: "Bekliyor", approved: "Onaylandı", ordered: "Sipariş verildi", high: "Yüksek", normal: "Normal", low: "Düşük", critical: "Kritik", paid: "Ödendi", partial: "Kısmi", planned: "Planlandı" };
// İndirme: bağlantı sayfaya eklenir ve adres hemen iptal edilmez (hemen iptal, bazı tarayıcılarda indirmenin hiç başlamamasına yol açıyordu).
function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url; link.download = filename; link.rel = "noopener"; link.style.display = "none";
  document.body.appendChild(link); link.click();
  window.setTimeout(() => { URL.revokeObjectURL(url); link.remove(); }, 60_000);
}

function LoadingScreen() {
  return <div className="loading-screen"><img src="/assets/teksanor-logo.webp" alt="Teksanor" /><div className="loading-line"><span /></div><p>Güvenli çalışma alanı hazırlanıyor...</p></div>;
}

function PageHeader({ active, period, organization, onBack, onNew, onImport, onExport, exportCount, canAdd }: { active: string; period: string; organization: Organization; onBack: () => void; onNew: () => void; onImport: () => void; onExport: () => void; exportCount: number; canAdd: boolean }) {
  const titles: Record<string, [string, string]> = {
    admin: ["Yönetim merkezi", "Kullanıcı erişimleri, veri yönetimi ve platform araçları tek yerde."],
    overview: ["Ana sayfa", "Kurumunuzun profili, departmanları, projeleri ve son faaliyetleri tek bakışta görün."],
    departments: ["Departmanlar", "Sorumluluk alanlarını ve günlük çalışma akışlarını düzenli bir kurum yapısında inceleyin."],
    rd: ["Ar-Ge çalışma alanı", "Fikir, bütçe, deney ve sonuç onaylarını izleyin."],
    projects: ["Proje portföyü", "Planlanan ve devam eden çalışmaları sorumlu, bütçe, tarih ve ilerleme bilgisiyle yönetin."],
    tasks: ["Görevler", "Departman görevlerini sorumlu, öncelik ve son tarihle takip edin."],
    "work-orders": ["İş emirleri", "Saha ve bakım iş emirlerini durum akışıyla yönetin."],
    assets: ["Ekipmanlar", "Makine, araç ve cihazları kod, konum, sorumlu ve bakım geçmişiyle yönetin."],
    maintenance: ["Bakım planları", "Periyodik bakımları planlayın; tamamlanan işlemden sonra yeni tarihi otomatik oluşturun."],
    "field-visits": ["Saha ziyaretleri", "Kontrol, kurulum ve bakım ziyaretlerini bulgularla kaydedin."],
    procurement: ["Satın alma", "Talep, onay, sipariş ve teslim sürecini tek akışta izleyin."],
    crm: ["Müşteri yönetimi", "Müşteri ilişkilerini ve görüşme geçmişini yönetin."],
    hr: ["İnsan kaynakları", "Çalışan kayıtlarını departmana göre düzenleyin."],
    risks: ["Risk ve kalite", "Riskleri olasılık ve etki matrisinde önceliklendirin."],
    automations: ["Otomasyon merkezi", "Tekrarlanan kontrolleri kurallarla otomatikleştirin."],
    agents: ["Yapay zekâ ekibi", "Departman görevlerine göre yapılandırılabilen kontrollü ajan prototiplerini inceleyin."],
    readiness: ["Ürün durumu", "Çalışan modülleri, sertleştirmeleri ve canlı müşteri öncesi kalan işleri görün."],
    financial: ["Finansal durum", "Borç, ödeme, limit ve dönemsel değişimleri ayrı finans çalışma alanında değerlendirin."],
    payments: ["Ödemeler ve borçlar", "Kart, yapılandırma, KMH ve ödeme planlarını yönetin."],
    expenses: ["Gelir ve giderler", "Dönemsel giderleri sade biçimde kaydedin ve izleyin."],
    treasury: ["Finansal analiz", "Eldeki nakdi, dövizleri, elden ve ziynet borçlarını TL karşılığıyla birlikte izleyin."],
    reports: ["Raporlar", "Dönemler arasındaki değişimi anlaşılır göstergelerle inceleyin."],
    files: ["Belgeler", "Finansal dosya, dekont, görsel ve Excel belgelerini güvenle saklayın."],
    company: ["Firma bilgileri", "Kurumsal kimlik ve iletişim bilgilerini kendi çalışma alanınızda yönetin."],
    users: ["Kullanıcı yönetimi", "Veri girecek kişileri oluşturun ve yetkilerini yönetin."],
  };
  const current = titles[active] ?? titles.overview;
  return <><div className="organization-strip"><div><Building2 size={16} /><span><b>{organization.name}</b>{organization.kind === "business" ? "Firma çalışma alanı" : "Kişisel çalışma alanı"}</span></div><em className={`subscription-badge ${organization.subscription_status}`}>{organization.subscription_status === "trialing" ? "14 günlük deneme" : organization.subscription_status === "active" ? "Aktif" : "Ödeme bekleniyor"}</em></div><div className="panel-heading"><div><span className="breadcrumb">TEKSANOR / {organization.name.toLocaleUpperCase("tr-TR")} / {(period === "Ocak 1970" ? "Dönem belirtilmedi" : period).toLocaleUpperCase("tr-TR")}</span><h1>{current[0]}</h1></div><div className="heading-actions">{(EXPORTABLE.has(active)||["financial","payments"].includes(active)) && <ExportMenu>{EXPORTABLE.has(active) && <button type="button" className="outline-button" onClick={onExport} disabled={!exportCount} title={exportCount ? `${exportCount} kaydı Excel dosyası olarak indir` : "Bu ekranda henüz indirilecek kayıt yok"}><Download size={17} /> Excel'e indir{exportCount ? ` (${exportCount})` : ""}</button>}{["financial", "payments"].includes(active) && <button type="button" className="outline-button" onClick={onImport} title="Excel veya CSV dosyasındaki ödeme kayıtlarını içeri alır"><FileSpreadsheet size={17} /> Excel'den içe al</button>}</ExportMenu>}{canAdd && <button className="panel-primary" onClick={onNew}><Plus size={17} /> {active === "projects" ? "Yeni proje" : active === "payments" ? "Yeni satır" : "Yeni kayıt"}</button>}</div></div></>;
}

function CompanyHome({ data, organizationId, canManage, projects, tasks, workOrders, fieldVisits, procurement, risks, onNavigate }: { data: DashboardData; organizationId: string; canManage: boolean; projects: Project[]; tasks: Task[]; workOrders: WorkOrder[]; fieldVisits: FieldVisit[]; procurement: ProcurementRequest[]; risks: Risk[]; onNavigate: (page: string) => void }) {
  const alerts = todayAlerts({ today: new Date().toISOString().slice(0, 10), tasks, risks, procurement, attentionCount: data.attentionCount, canView: (page) => data.access?.viewModules?.includes(page) ?? true });
  // T7: tek "Bugün" listesi. Onaylar, aksiyonlar, finans takibi ve servis işleri aynı listede; geri kalanı "Daha fazla" altında.
  return <>
    <TodayCard key={organizationId} organizationId={organizationId} profile={data.profile} canManage={canManage} onNavigate={onNavigate} alerts={alerts} />
    <details className="home-more"><summary>Daha fazla</summary>
    
    {data.access.viewModules.includes("work-orders")&&<FlowsCard organizationId={organizationId}/>}
    <section className="company-command-hero"><div><span>KURUMSAL ÇALIŞMA ALANI</span><h2>{data.profile?.legal_name || data.organization.name}</h2><p>{data.profile?.about || "Firmanızın temel bilgilerini, projelerini ve günlük çalışmalarını burada bir arada tutun."}</p><button type="button" onClick={() => onNavigate("company")}>Firma bilgilerini aç <ArrowRight size={16} /></button></div><div className="command-hero-mark"><Building2 size={42} /><span>Faaliyet alanı</span><b>{data.profile?.sector || "Henüz eklenmedi"}</b></div></section>
    <OverviewModuleWidgets tasks={tasks} workOrders={workOrders} fieldVisits={fieldVisits} procurement={procurement} risks={risks} onNavigate={onNavigate} />
    {/* Sol menüyü tekrar eden "hızlı geçiş" kutuları kaldırıldı (aynı sayfada iki aynı hedef olmasın). */}
    <section className="company-activity-board"><div><span>SON FAALİYETLER</span><h3>Çalışma alanındaki güncel hareketler</h3></div><div>{data.activity.length ? data.activity.slice(0, 5).map((item) => { const target = ACTIVITY_TARGET[item.entity_type]; const body = <><i /><span><b>{item.details || "Çalışma alanında işlem yapıldı"}</b><small>{new Date(item.created_at).toLocaleString("tr-TR")}</small></span></>;
      return target ? <article key={item.id}>{target.startsWith("/") ? <a className="activity-link" href={target}>{body}</a> : <button type="button" className="activity-link" onClick={() => onNavigate(target)}>{body}</button>}</article> : <article key={item.id}>{body}</article>; }) : <p>Henüz faaliyet kaydı bulunmuyor.</p>}</div></section></details>
  </>;
}

const departmentCatalog = [
  { name: "Yönetim ve strateji", icon: Gauge, description: "Hedefleri, kararları ve departmanlar arası öncelikleri tek yönetim gündeminde toplar.", roles: ["Hedef ve karar kaydı", "Aylık yönetim özeti", "Sorumlu ve termin"], workflow: ["Hedefi ve ölçülebilir sonucu tanımlayın.", "Kararı sorumlu ve tarihle kaydedin.", "Aylık yönetim toplantısında gerçekleşeni kapatın."], records: ["Yönetim kararları", "Bütçe ve faaliyet özeti", "Yetki matrisi"], legal: "Karar, yetki, tarih ve değişiklik geçmişi aynı kayıtta saklanır; böylece yönetim süreci izlenebilir kalır.", sheet: "Toplu hedef listesi tabloyla hazırlanabilir; kesin kararın sahibi ve onayı panelde ayrıca kaydedilir." },
  { name: "Finans ve hazine", icon: Landmark, description: "Nakit akışı, borç-alacak, banka, döviz ve altın etkisini güncel TL karşılığıyla izler.", roles: ["Nakit planı", "Vade ve ödeme takibi", "Yönetim raporu"], workflow: ["Hesap, borç ve ödeme kayıtlarını döneme bağlayın.", "Dövizli tutarları kaynak kuru ile izleyin.", "Vade ve sapmaları finans gündemine alın."], records: ["Banka ve kasa listesi", "Borç/ödeme planı", "Dekont ve mutabakat"], legal: "Panel iç finans takibini ve yönetim raporlamasını yürütür; resmî muhasebe kayıtları kendi kayıt düzeninde korunur.", sheet: "Excel/CSV aktarımı bu bölümde aktiftir; aktarım sonucu ön izleme ekranında gösterilir." },
  { name: "Muhasebe ve vergi koordinasyonu", icon: FileSpreadsheet, description: "Ön muhasebe belgelerini dönemlere ayırır ve dönem dosyasını düzenli biçimde hazırlar.", roles: ["Fatura ve dekont düzeni", "Dönem dosyası", "Kayıt koordinasyonu"], workflow: ["Belgeyi doğru dönem ve işlemle eşleştirin.", "Eksik belge listesini dönem kapanmadan tamamlayın.", "Onaylı dönem dosyasını arşivleyin."], records: ["Fatura/dekont", "Gider sınıflandırması", "Dönem kontrol listesi"], legal: "Asıl belgeler, işlem bağlantıları ve dönem geçmişi değişiklik iziyle birlikte korunur.", sheet: "Ön muhasebe listesi tabloyla taşınabilir; beyan ve resmî kayıt ayrı işlem düzeninde yürütülür." },
  { name: "Proje ve mühendislik", icon: BriefcaseBusiness, description: "Kapsamı, teknik teslimleri, sorumluları, bütçeyi ve kilometre taşlarını yönetir.", roles: ["Proje planı", "Teknik doküman", "İlerleme ve teslim"], workflow: ["Kapsamı ve kabul ölçütünü yazın.", "Görevleri sorumlu ve hedef tarihle ayırın.", "Değişiklikleri onay kaydıyla yönetin ve teslimi kapatın."], records: ["İş kapsamı", "Çizim/şartname", "Test ve teslim tutanağı"], legal: "Fikrî hak, gizlilik, iş güvenliği ve müşteri kabul koşulları proje kaydıyla ilişkilendirilir.", sheet: "İş kırılımı tablosu hazırlanabilir; güncel durum proje ve görev ekranından yönetilir." },
  { name: "Operasyon yönetimi", icon: Workflow, description: "Günlük iş akışlarını, iş emirlerini, saha ziyaretlerini ve teslim kalitesini düzenler.", roles: ["Günlük iş planı", "İş emri ve saha", "Operasyon göstergeleri"], workflow: ["Talebi iş emrine dönüştürün.", "Ekip, konum, tarih ve güvenlik gereksinimini atayın.", "Saha kanıtı ve teslim onayıyla işi kapatın."], records: ["İş emri", "Saha fotoğrafı/tutanak", "Teslim ve sapma kaydı"], legal: "Saha faaliyetlerinde iş sağlığı ve güvenliği, çalışan yetkinliği ve müşteri sahası kuralları uygulanmalıdır.", sheet: "Toplu iş planı tabloyla hazırlanabilir; saha gerçekleşmeleri iş emri ve ziyaret ekranında tutulur." },
  { name: "Satın alma ve tedarik", icon: HandCoins, description: "Talep, teklif, onay, sipariş ve teslim sürecini izlenebilir hâle getirir.", roles: ["Talep ve onay", "Teklif karşılaştırma", "Tedarikçi performansı"], workflow: ["İhtiyacı teknik şart ve bütçeyle açın.", "Teklifleri aynı ölçütlerle karşılaştırın.", "Yetkili onayından sonra sipariş ve teslimi kaydedin."], records: ["Satın alma talebi", "Teklifler", "Sipariş/teslim belgesi"], legal: "Yetki limiti, çıkar çatışması ve tedarikçi kişisel verileri için şirket politikaları uygulanmalıdır.", sheet: "Teklif karşılaştırma tablosu destekleyici belge olarak yüklenebilir; onay panelde kayıt altına alınır." },
  { name: "Satış ve iş geliştirme", icon: BarChart3, description: "Fırsatları, görüşmeleri, teklifleri ve sözleşmeye giden ticari süreci yönetir.", roles: ["Fırsat havuzu", "Teklif ve görüşme", "Satış hedefi"], workflow: ["Aday müşteriyi ve ihtiyacı kaydedin.", "Teklif, sorumlu ve sonraki adımı belirleyin.", "Kazanılan işi sözleşme ve projeye aktarın."], records: ["Müşteri/fırsat kartı", "Teklif", "Görüşme notu"], legal: "Ticari ileti tercihi, veri kullanım amacı ve teklif bilgilendirmesi müşteri kaydında görünür tutulur.", sheet: "Mevcut müşteri listesi kontrollü tabloyla hazırlanabilir; güncel iletişim geçmişi CRM ekranında tutulur." },
  { name: "Müşteri deneyimi ve destek", icon: UserPlus, description: "Talep, şikâyet, teslim sonrası iletişim ve çözüm sürelerini kayıt altında tutar.", roles: ["Talep kaydı", "Çözüm süresi", "Müşteri geri bildirimi"], workflow: ["Talebi konu ve önceliğe göre açın.", "Sorumlu ile hedef yanıt süresini belirleyin.", "Çözüm kanıtı ve müşteri teyidiyle kapatın."], records: ["Talep/şikâyet", "Yazışma özeti", "Çözüm ve kapanış"], legal: "Gereksiz kişisel veri yazılmamalı; özel nitelikli veri yalnızca açık hukuki dayanak ve güçlü erişim kontrolüyle işlenmelidir.", sheet: "Toplu geçmiş aktarımı tabloyla hazırlanabilir; yeni talepler tekil kayıt olarak izlenir." },
  { name: "İnsan ve organizasyon", icon: Users, description: "Çalışan, rol, yetki, işe giriş, izin, gelişim ve performans süreçlerini düzenler.", roles: ["Çalışan ve rol", "İşe uyum", "Gelişim ve izin"], workflow: ["Pozisyon, sorumlu ve erişimi tanımlayın.", "Zorunlu belge ve eğitimleri tamamlayın.", "Yetki ve çalışma durumunu düzenli gözden geçirin."], records: ["Özlük süreci kontrolü", "Eğitim/yetkinlik", "İzin ve görev değişikliği"], legal: "Özlük verilerine erişim görevle sınırlandırılmalı; çalışan bilgilendirmesi, saklama ve imha süreçleri kayıt altına alınmalıdır.", sheet: "Personel ana listesi hazırlanabilir; hassas belgeler herkese açık tabloda tutulmamalıdır." },
  { name: "Bilgi teknolojileri ve güvenlik", icon: Database, description: "Kullanıcı erişimlerini, cihazları, yedekleri, olayları ve hizmet sürekliliğini yönetir.", roles: ["Erişim yönetimi", "Yedek ve geri dönüş", "Güvenlik olayı"], workflow: ["Varlık ve hesap envanteri oluşturun.", "En az yetkiyle erişim verin ve değişiklikleri kaydedin.", "Yedek geri dönüşünü ve olay müdahalesini test edin."], records: ["Kullanıcı/yetki matrisi", "Varlık envanteri", "Olay ve yedek testi"], legal: "Kişisel veri güvenliği için teknik ve idari tedbirler riskle orantılı uygulanmalı; erişimler ve ihlaller kayıt altına alınmalıdır.", sheet: "Envanter tablosu kullanılabilir; parola, gizli anahtar ve erişim kodları tabloya yazılmamalıdır." },
  { name: "Hukuk ve uyum", icon: ShieldCheck, description: "Sözleşme, kişisel veri, politika, yetki ve saklama süreçlerinin takibini koordine eder.", roles: ["Sözleşme takibi", "KVKK envanteri", "Politika ve onay"], workflow: ["Yükümlülük ve sorumluyu kaydedin.", "Son tarih, yenileme ve onay ihtiyacını izleyin.", "Değişiklikleri sürüm ve karar kaydıyla kapatın."], records: ["Sözleşme envanteri", "Aydınlatma/politika", "Onay ve süre kaydı"], legal: "Sözleşmenin yürürlük tarihi, tarafı, yenileme koşulu ve sürümleri tek envanterde izlenir.", sheet: "Sözleşme envanteri tabloyla hazırlanabilir; imzalı asıl ve onaylı sürüm belge alanında saklanır." },
  { name: "Kalite ve risk yönetimi", icon: AlertTriangle, description: "Riskleri, uygunsuzlukları, düzeltici faaliyetleri ve kalite ölçütlerini görünür kılar.", roles: ["Risk kaydı", "Kalite kontrol", "Düzeltici faaliyet"], workflow: ["Riski olasılık ve etkiyle değerlendirin.", "Önlem, sorumlu ve hedef tarih atayın.", "Kanıtı kontrol edip kalan riski yeniden puanlayın."], records: ["Risk/uygunsuzluk", "Kontrol planı", "Düzeltici faaliyet kanıtı"], legal: "Yasal zorunluluklar ve sektörel standartlar ayrı yükümlülük olarak takip edilmeli; otomatik öneri insan onayı olmadan kapatılmamalıdır.", sheet: "Risk envanteri tabloyla hazırlanabilir; güncel sahiplik ve kapanış risk ekranında yönetilir." },
  { name: "Ar-Ge ve inovasyon", icon: Bot, description: "Fikirleri, deneyleri, prototipleri ve doğrulanmış teknik öğrenimleri portföy olarak yönetir.", roles: ["Fikir ve hipotez", "Prototip/deney", "Teknik kazanım"], workflow: ["Problemi ve başarı ölçütünü yazın.", "Sınırlı deney planlayıp sonucu kaydedin.", "Devam, durdurma veya projeye dönüş kararını kayıt altına alın."], records: ["Fikir kartı", "Deney planı/sonucu", "Teknik karar kaydı"], legal: "Fikrî hak, lisans, gizlilik ve üçüncü taraf veri kaynakları deney kaydında açıkça belirtilir.", sheet: "Deney listesi tabloyla hazırlanabilir; teknik kanıt ve karar proje belgelerinde tutulur." },
];

const deptSlug = (name: string) => DEPARTMENTS.find((d) => d.name === name)?.slug;

const departmentLinks: Record<string, [string, string]> = {
  "Yönetim ve strateji": ["overview", "Yönetim özetini aç"],
  "Finans ve hazine": ["financial", "Finans çalışma alanını aç"],
  "Muhasebe ve vergi koordinasyonu": ["expenses", "Gelir ve giderleri aç"],
  "Proje ve mühendislik": ["projects", "Proje portföyünü aç"],
  "Operasyon yönetimi": ["work-orders", "İş emirlerini aç"],
  "Satın alma ve tedarik": ["procurement", "Satın alma talebini aç"],
  "Satış ve iş geliştirme": ["crm", "Müşteri yönetimini aç"],
  "Müşteri deneyimi ve destek": ["crm", "Müşteri yönetimini aç"],
  "İnsan ve organizasyon": ["hr", "İnsan kaynaklarını aç"],
  "Bilgi teknolojileri ve güvenlik": ["users", "Kullanıcı yönetimini aç"],
  "Hukuk ve uyum": ["risks", "Risk ve kaliteyi aç"],
  "Kalite ve risk yönetimi": ["risks", "Risk ve kaliteyi aç"],
  "Ar-Ge ve inovasyon": ["projects", "Proje portföyünü aç"],
};

function DepartmentsView({ onNavigate }: { onNavigate: (page: string) => void }) {
  return <><section className="department-intro"><span>13 TEMEL İŞ BİRİMİ</span><h2>Her departmanın görevi, kaydı ve onay sınırı açık olsun.</h2><a className="panel-primary department-control-link" href="/birimler">Birimler kontrol merkezini aç <ArrowRight size={16} /></a><p>Bu çalışma planı farklı ölçeklerdeki şirketlerin günlük operasyonlarını tek düzende toplar. Küçük ekiplerde bir kişi birden fazla alanı yürütebilir; kayıt, sorumluluk ve onay adımları yine ayrı kalır.</p></section><section className="department-grid">{departmentCatalog.map(({ name, icon: Icon, description, roles, workflow, records, legal, sheet }) => { const link = departmentLinks[name]; return <article key={name}><div className="department-card-head"><Icon size={23} /><span>İŞ BİRİMİ</span></div><h3>{name}</h3><p>{description}</p><ul>{roles.map((role) => <li key={role}><Check size={14} />{role}</li>)}</ul><details><summary>Çalışma sistemini gör <ArrowRight size={15} /></summary><div className="department-playbook"><section><b>İş akışı</b><ol>{workflow.map((step) => <li key={step}>{step}</li>)}</ol></section><section><b>Toplanacak kayıtlar</b><ul>{records.map((record) => <li key={record}><Files size={13} />{record}</li>)}</ul></section><section><b>Tablo ve Excel kullanımı</b><p>{sheet}</p></section><section className="department-legal"><b>Kayıt düzeni</b><p>{legal}</p></section></div></details>{deptSlug(name) && <a className="department-open-button" href={`/birimler?birim=${deptSlug(name)}`}>Birim sayfasını aç <ArrowRight size={15} /></a>}{link && <button type="button" className="department-open-button" onClick={() => onNavigate(link[0])}>{link[1]} <ArrowRight size={15} /></button>}</article>; })}</section><aside className="department-compliance-note"><ShieldCheck size={22} /><span><b>Ortak veri ilkesi</b><p>Yalnızca iş için gerekli bilgi toplanır; erişim görevle sınırlandırılır; kaydın sahibi, amacı ve onay durumu görünür tutulur.</p></span></aside></>;
}

function ProjectsView({ projects, onAdd }: { projects: Project[]; onAdd: () => void }) {
  const statusLabel = { planning: "Planlama", active: "Devam ediyor", on_hold: "Beklemede", completed: "Tamamlandı" };
  return <section className="projects-workspace"><div className="project-portfolio-head"><div><span>PROJE PORTFÖYÜ</span><h2>Çalışmaları görünür ve sorumlu hâle getirin.</h2><p>Her proje için kapsam, departman, sorumlu, hedef tarih, bütçe ve ilerleme bilgisi aynı yerde tutulur.</p></div><button className="panel-primary" onClick={onAdd}><Plus size={17} /> Proje oluştur</button></div>{projects.length ? <div className="project-card-grid">{projects.map((project) => <article key={project.id}><div className="project-card-top"><span>{project.department}</span><em className={project.status}>{statusLabel[project.status]}</em></div><h3>{project.name}</h3><p>{project.description || "Proje açıklaması henüz eklenmedi."}</p><div className="project-progress"><span><b>İlerleme</b><em>%{project.progress}</em></span><i><b style={{ width: `${project.progress}%` }} /></i></div><dl><div><dt>Sorumlu</dt><dd>{project.owner_name || "Atanmadı"}</dd></div><div><dt>Hedef tarih</dt><dd>{project.target_date || "Belirlenmedi"}</dd></div><div><dt>Bütçe</dt><dd>{project.budget ? formatMoney(project.budget) : "Belirlenmedi"}</dd></div></dl></article>)}</div> : <div className="project-empty"><BriefcaseBusiness size={34} /><h3>İlk projenizi oluşturun</h3><p>Şirket içi çalışma, müşteri işi, mühendislik geliştirmesi veya yatırım projesi ekleyebilirsiniz.</p><button className="panel-primary" onClick={onAdd}><Plus size={17} /> Yeni proje</button></div>}</section>;
}

const agentCatalog = [
  { name: "Finans Kontrol Ajanı", department: "Finans ve mali işler", task: "Vade yaklaşan kayıtları özetler, dövizli borçların TL etkisini açıklar ve tutarsızlıkları incelemeye sunar.", boundary: "Ödeme yapamaz, kaydı silemez; finans sorumlusunun onayı olmadan kritik işlem başlatamaz.", target: "financial" },
  { name: "Proje Koordinasyon Ajanı", department: "Proje ve mühendislik", task: "Hedef tarihleri, ilerleme oranlarını ve eksik sorumlu alanlarını izler; haftalık proje özeti hazırlar.", boundary: "Proje kapsamını veya bütçesini kendi başına değiştiremez.", target: "projects" },
  { name: "Operasyon Takip Ajanı", department: "Operasyon ve satın alma", task: "Tekrarlanan talepleri sınıflandırır, geciken işleri işaretler ve sorumlu ekip için takip listesi oluşturur.", boundary: "Sipariş veremez veya tedarikçi adına taahhütte bulunamaz.", target: "departments" },
  { name: "Yönetim Raporlama Ajanı", department: "Yönetim ve strateji", task: "Departmanlardan gelen doğrulanmış bilgileri sade bir yönetim notunda birleştirir ve karar bekleyen konuları ayırır.", boundary: "Nihai karar vermez; yalnızca kaynak gösteren bir taslak hazırlar.", target: "overview" },
];

function FinancialOverview({ data, latest, previous, debtChange, payments, canManage, onDelete, onNavigate }: { data: DashboardData; latest: Summary; previous?: Summary; debtChange: number; payments: Payment[]; canManage: boolean; onDelete: (id: string) => void; onNavigate: (page: string) => void }) {
  const utilization = latest.total_limit ? (latest.total_debt / latest.total_limit) * 100 : 0;
  const cards = [
    { label: "Toplam borç", value: shortMoney(latest.total_debt), change: debtChange, note: "Önceki döneme göre", icon: CircleDollarSign, tone: "blue", target: "payments" },
    { label: "Aylık ödeme", value: shortMoney(latest.monthly_payment), change: previous ? ((latest.monthly_payment - previous.monthly_payment) / previous.monthly_payment) * 100 : 0, note: "Planlanan ödeme", icon: CreditCard, tone: "gold", target: "payments" },
    { label: "KMH borcu", value: shortMoney(latest.overdraft_debt), change: previous ? ((latest.overdraft_debt - previous.overdraft_debt) / previous.overdraft_debt) * 100 : 0, note: "Ek hesap toplamı", icon: Gauge, tone: "violet", target: "payments" },
    { label: "Asgari ödeme", value: shortMoney(latest.minimum_payment), change: previous ? ((latest.minimum_payment - previous.minimum_payment) / previous.minimum_payment) * 100 : 0, note: "Bu dönem", icon: WalletCards, tone: "green", target: "reports" },
  ];
  return <>
    <section className="stat-grid">{cards.map(({ label, value, change, note, icon: Icon, tone, target }) => <button type="button" className="stat-card clickable" key={label} onClick={() => onNavigate(target)}><div className={`stat-icon ${tone}`}><Icon size={20} /></div><span className="card-menu-icon" aria-hidden="true"><ArrowRight size={18} /></span><span>{label}</span><strong>{value}</strong><small className={change <= 0 ? "positive" : "negative"}>{change <= 0 ? <ArrowDownRight size={14} /> : <ArrowUpRight size={14} />}{Math.abs(change).toLocaleString("tr-TR", { maximumFractionDigits: 1 })}% <em>{note}</em></small></button>)}</section>
    <section className="insight-grid">
      <article className="chart-card"><CardTitle title="Borç değişimi" subtitle="Dönemsel toplam borç" /><div className="bar-chart">{data.summaries.map((item) => { const max = Math.max(...data.summaries.map((summary) => summary.total_debt)); return <div className="bar-column" key={item.id}><div className="bar-value">{shortMoney(item.total_debt).replace(" ₺", "")}</div><div className="bar-track"><div className="bar-fill" style={{ height: `${Math.max(16, item.total_debt / max * 100)}%` }} /></div><span>{item.period.split(" 2026")[0]}</span></div>; })}</div></article>
      <article className="ratio-card"><CardTitle title="Limit kullanım oranı" subtitle="Borç / toplam limit" /><div className="ratio-ring" style={{ background: `conic-gradient(#d4ad67 ${Math.min(utilization, 100)}%, #e9eef5 0)` }}><div><strong>%{utilization.toLocaleString("tr-TR", { maximumFractionDigits: 1 })}</strong><span>Kullanım</span></div></div><div className="ratio-legend"><span><i className="gold" />Toplam borç <b>{shortMoney(latest.total_debt)}</b></span><span><i />Kalan limit <b>{shortMoney(Math.max(0, latest.total_limit - latest.total_debt))}</b></span></div></article>
      <article className="attention-card"><div className="attention-head"><span><AlertTriangle size={18} />Yakın takip</span><em>{data.attentionCount} takip notu</em></div><div className="attention-list">{payments.filter((item) => item.important_note).slice(0, 4).map((item) => <div key={item.id}><div className="attention-bank">{item.bank_name.slice(0, 2).toUpperCase()}</div><span><b>{item.owner_name} · {item.bank_name}</b><small>{item.important_note}</small></span><strong>{shortMoney(item.minimum_payment)}</strong></div>)}</div></article>
    </section>
    <RecentPayments payments={payments.slice(0, 7)} isAdmin={canManage} onDelete={onDelete} />
  </>;
}

function CardTitle({ title, subtitle }: { title: string; subtitle: string }) { return <div className="card-title"><div><h3>{title}</h3><p>{subtitle}</p></div><span className="card-menu-icon" aria-hidden="true"><MoreHorizontal size={18} /></span></div>; }

function RecentPayments({ payments, isAdmin, onEdit, onDelete }: { payments: Payment[]; isAdmin: boolean; onEdit?: (payment: Payment) => void; onDelete: (id: string) => void }) {
  return <section className="table-card"><div className="table-heading"><div><h3>Ödeme kayıtları</h3><p>Her kayıt seçilen aya bağlı tutulur; düzeltmeler yalnızca o ayı etkiler.</p></div><span>{payments.length} kayıt</span></div><div className="responsive-table"><table><thead><tr><th>Dönem</th><th>Kişi / hesap</th><th>Banka</th><th>Toplam borç</th><th>Aylık ödeme</th><th>Asgari ödeme</th><th>Durum</th><th /></tr></thead><tbody>{payments.map((item) => <tr key={item.id}><td><b>{item.period}</b></td><td><div className="table-account"><span>{item.owner_name[0]}</span><div><b>{item.owner_name}</b><small>{item.account_name}</small></div></div></td><td>{item.bank_name}</td><td><b>{paymentFieldMissing(item,"totalDebt") ? "Bilgi eksik" : formatMoney(item.total_debt)}</b></td><td>{paymentFieldMissing(item,"monthlyPayment") ? "Bilgi eksik" : formatMoney(item.monthly_payment)}</td><td>{paymentFieldMissing(item,"minimumPayment") ? "Bilgi eksik" : formatMoney(item.minimum_payment)}</td><td><span className={`status-badge ${item.workflow_status}`}>{statusText[item.workflow_status]}</span></td><td>{isAdmin && <div className="row-actions">{onEdit && <button title="Kaydı düzenle" onClick={() => onEdit(item)}><Pencil size={15} /></button>}<button className="danger" title="Sil" onClick={() => onDelete(item.id)}><Trash2 size={16} /></button></div>}</td></tr>)}</tbody></table></div></section>;
}

function PaymentsView({ payments, periods, selectedPeriod, onPeriodChange, organizationId, isAdmin, onNew, onExport, onSaved, onNavigate, onDelete }: { payments: Payment[]; periods: string[]; selectedPeriod: string; onPeriodChange: (period: string) => void; organizationId: string; isAdmin: boolean; onNew: () => void; onExport: () => void; onSaved: () => Promise<void>; onNavigate: (page: string) => void; onDelete: (id: string) => void }) {
  const totalDebt = payments.reduce((sum, item) => sum + Number(item.total_debt), 0);
  const monthlyPayment = payments.reduce((sum, item) => sum + Number(item.monthly_payment), 0);
  const minimumPayment = payments.reduce((sum, item) => sum + Number(item.minimum_payment), 0);
  const paidAmount = payments.reduce((sum, item) => sum + Number(item.paid_amount || 0), 0);
  const remainingDebt = payments.reduce((sum, item) => sum + Math.max(Number(item.total_debt) - Number(item.paid_amount || 0), 0), 0);
  return <>
    <section className="finance-workbook-head">
      <div><span>FİNANS ÇALIŞMA DEFTERİ</span><h2>Kart ve borç kayıtlarını Excel rahatlığında yönetin.</h2><p>Bir hücreyi değiştirip satırın sonundaki “Kaydet” düğmesine basın. Aylık özetler ve raporlar kendiliğinden yenilenir.</p></div>
      <div className="workbook-actions"><button type="button" className="outline-button" onClick={() => onNavigate("reports")}><BarChart3 size={17} /> Raporları aç</button></div>
    </section>
    <section className="payment-period-bar"><div><span>AYLIK TAKİP</span><b>Çalışılacak dönemi seçin</b><small>Ağustos kaydı Ağustos altında kalır; seçtiğiniz ayın toplamı ayrı hesaplanır.</small></div><label><span>Gösterilen ay</span><select value={selectedPeriod} onChange={(event) => onPeriodChange(event.target.value)}><option value="all">Tüm dönemler</option>{periods.map((period) => <option key={period} value={period}>{period}</option>)}</select></label></section>
    <div className="workbook-summary"><article><span>Toplam borç</span><b>{formatMoney(totalDebt)}</b></article><article><span>Ödenen</span><b>{formatMoney(paidAmount)}</b></article><article><span>Kalan borç</span><b>{formatMoney(remainingDebt)}</b></article><article><span>Aylık ödeme</span><b>{formatMoney(monthlyPayment)}</b></article><article><span>Asgari ödeme</span><b>{formatMoney(minimumPayment)}</b></article><article><span>Kayıt sayısı</span><b>{payments.length}</b></article></div>
    <section className="finance-sheet-card"><div className="sheet-caption"><div><FileSpreadsheet size={20} /><span><b>Düzenlenebilir finans tablosu</b><small>Ödenen tutarı girdikçe kalan borç otomatik hesaplanır.</small></span></div><em>{isAdmin ? "Düzenleme açık" : "Görüntüleme modu"}</em></div><div className="finance-sheet-scroll"><table className="finance-sheet"><thead><tr><th>Dönem</th><th>Kişi</th><th>Banka</th><th>Kart / hesap</th><th>Limit</th><th>Toplam borç</th><th>Ödenen</th><th>Kalan</th><th>Durum</th><th>Ödeme tarihi</th><th>Aylık ödeme</th><th>Asgari</th><th>Son ödeme</th><th>Takip notu</th><th>İşlem</th></tr></thead><tbody>{payments.map((payment) => <FinanceSheetRow key={payment.id} payment={payment} organizationId={organizationId} editable={isAdmin} onSaved={onSaved} onDelete={onDelete} />)}</tbody></table></div>{!payments.length && <EmptyState icon={CreditCard} title="Bu dönemde kayıt yok" text="Yeni satır düğmesiyle ilk kart veya borç kaydını ekleyin." />}</section>
  </>;
}

function FinanceSheetRow({ payment, organizationId, editable, onSaved, onDelete }: { payment: Payment; organizationId: string; editable: boolean; onSaved: () => Promise<void>; onDelete: (id: string) => void }) {
  const initial = (field: string, value: number) => paymentFieldMissing(payment, field) ? "" : value;
  const [row, setRow] = useState({ period: payment.period, ownerName: payment.owner_name, bankName: payment.bank_name, accountName: payment.account_name, totalLimit: initial("totalLimit", payment.total_limit), totalDebt: initial("totalDebt", payment.total_debt), paidAmount: initial("paidAmount", payment.paid_amount || 0), paymentStatus: payment.payment_status || "planned", paidAt: payment.paid_at ?? "", monthlyPayment: initial("monthlyPayment", payment.monthly_payment), minimumPayment: initial("minimumPayment", payment.minimum_payment), dueDate: payment.due_date ?? "", importantNote: payment.important_note ?? "" });
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const change = (key: keyof typeof row, value: string) => { setDirty(true); setRow((current) => ({ ...current, [key]: value })); };
  async function save() {
    setSaving(true);
    const response = await fetch(`/api/payments/${payment.id}`, { method: "PATCH", headers: { "Content-Type": "application/json", "X-Organization-Id": organizationId }, body: JSON.stringify({ ...row, restructuring: payment.restructuring, nextInstallment: payment.next_installment, overdraftDebt: payment.overdraft_debt, overdraftLimit: payment.overdraft_limit, interestRate: payment.interest_rate, interestDebt: payment.interest_debt }) });
    setSaving(false);
    if (!response.ok) return;
    setDirty(false);
    await onSaved();
  }
  const input = (key: keyof typeof row, type = "text") => <input type={type} value={String(row[key])} disabled={!editable} onChange={(event) => change(key, event.target.value)} />;
  return <tr className={dirty ? "dirty" : ""}><td>{input("period")}</td><td>{input("ownerName")}</td><td>{input("bankName")}</td><td>{input("accountName")}</td><td>{input("totalLimit", "number")}</td><td>{input("totalDebt", "number")}</td><td>{input("paidAmount", "number")}</td><td><b>{formatMoney(Math.max(Number(row.totalDebt) - Number(row.paidAmount), 0))}</b></td><td><select value={row.paymentStatus} disabled={!editable} onChange={(event) => change("paymentStatus", event.target.value)}><option value="planned">Planlandı</option><option value="partial">Kısmi ödendi</option><option value="paid">Ödendi</option><option value="overdue">Gecikti</option></select></td><td>{input("paidAt", "date")}</td><td>{input("monthlyPayment", "number")}</td><td>{input("minimumPayment", "number")}</td><td>{input("dueDate", "date")}</td><td>{input("importantNote")}</td><td><div className="sheet-row-actions">{editable && <button type="button" className={dirty ? "save ready" : "save"} disabled={!dirty || saving} onClick={() => void save()}>{saving ? "Kaydediliyor" : "Kaydet"}</button>}{editable && <button type="button" className="delete" onClick={() => onDelete(payment.id)} aria-label="Satırı sil"><Trash2 size={15} /></button>}</div></td></tr>;
}

function ExpensesView({ expenses, latest }: { expenses: Expense[]; latest: Summary }) {
  return <div className="content-grid"><section className="table-card wide"><div className="table-heading"><div><h3>Gider kayıtları</h3><p>Basit kategori ve açıklama düzeni</p></div><span>{expenses.length} kayıt</span></div>{expenses.length ? <div className="responsive-table"><table><thead><tr><th>Dönem</th><th>Kişi</th><th>Kategori</th><th>Açıklama</th><th>Tutar</th><th>Durum</th></tr></thead><tbody>{expenses.map((item) => <tr key={item.id}><td>{item.period}</td><td>{item.owner_name}</td><td>{item.category}</td><td>{item.description}</td><td><b>{formatMoney(item.amount)}</b></td><td><span className={`status-badge ${item.workflow_status}`}>{statusText[item.workflow_status as keyof typeof statusText] ?? item.workflow_status}</span></td></tr>)}</tbody></table></div> : <EmptyState icon={WalletCards} title="Henüz gider kaydı yok" text="Yeni kayıt düğmesiyle kira, yakıt, mutfak, fatura veya şirket harcaması ekleyin." />}</section><aside className="expense-side"><span>Son dönem gider toplamı</span><strong>{formatMoney(latest.expense_total)}</strong><p>PDF’deki kira, mutfak, yakıt ve fatura kalemlerinden oluşturulan başlangıç özeti.</p></aside></div>;
}

const currencyLabels: Record<string, string> = {
  TRY: "Türk lirası", USD: "ABD doları", EUR: "Euro", GBP: "İngiliz sterlini", CHF: "İsviçre frangı",
  CAD: "Kanada doları", AUD: "Avustralya doları", JPY: "Japon yeni", CNY: "Çin yuanı", AED: "BAE dirhemi",
  SAR: "Suudi Arabistan riyali", QAR: "Katar riyali", KWD: "Kuveyt dinarı", AZN: "Azerbaycan manatı",
  BGN: "Bulgar levası", RON: "Rumen leyi", RUB: "Rus rublesi", DKK: "Danimarka kronu",
  SEK: "İsveç kronu", NOK: "Norveç kronu", KRW: "Güney Kore wonu", PKR: "Pakistan rupisi", IRR: "İran riyali",
  GRAM_GOLD: "Gram altın", QUARTER_GOLD: "Çeyrek altın", HALF_GOLD: "Yarım altın", FULL_GOLD: "Tam altın",
  REPUBLIC_GOLD: "Cumhuriyet altını", ATA_GOLD: "Ata altın", BRACELET_22K_GRAM: "22 ayar bilezik (gram)",
};

const fiatCodes = ["TRY", "USD", "EUR", "GBP", "CHF", "CAD", "AUD", "JPY", "CNY", "AED", "SAR", "QAR", "KWD", "AZN", "BGN", "RON", "RUB", "DKK", "SEK", "NOK", "KRW", "PKR", "IRR"];
const goldCodes = ["GRAM_GOLD", "QUARTER_GOLD", "HALF_GOLD", "FULL_GOLD", "REPUBLIC_GOLD", "ATA_GOLD", "BRACELET_22K_GRAM"];

function originalAmount(amount: number, currency: string) {
  if (currency === "TRY") return formatMoney(amount);
  if (currency === "USD") return `${number.format(amount)} USD`;
  if (currency === "EUR") return `${number.format(amount)} EUR`;
  if (goldCodes.includes(currency)) return `${number.format(amount)} ${currencyLabels[currency] ?? currency}`;
  return `${number.format(amount)} ${currency}`;
}

function TreasuryView({ data, onBalance, onDebt }: { data: TreasuryData; onBalance: () => void; onDebt: () => void }) {
  const negative = data.summary.netAfterDebtAndExpense < 0;
  return <>
    <section className="treasury-summary">
      <article><div className="treasury-icon cash"><Banknote /></div><span>Eldeki toplam</span><strong>{formatMoney(data.summary.totalCashTL)}</strong><small>Dövizler TL karşılığına çevrildi</small></article>
      <article><div className="treasury-icon debt"><HandCoins /></div><span>Elden ve ziynet borcu</span><strong>{formatMoney(data.summary.totalManualDebtTL)}</strong><small>{data.summary.unresolvedGoldCount ? `${data.summary.unresolvedGoldCount} altın kaydı için fiyat gerekli` : "Tüm kayıtların TL karşılığı hazır"}</small></article>
      <article><div className="treasury-icon expense"><WalletCards /></div><span>Son dönem gideri</span><strong>{formatMoney(data.summary.latestExpenseTL)}</strong><small>PDF dönem özetinden</small></article>
      <article className={negative ? "negative" : "positive"}><div className="treasury-icon net"><CircleDollarSign /></div><span>Net kullanılabilir görünüm</span><strong>{formatMoney(data.summary.netAfterDebtAndExpense)}</strong><small>Eldeki − elden borç − dönem gideri</small></article>
    </section>
    <section className="currency-rate-panel tcmb-compact-panel">
      <div className="market-panel-heading"><div><CircleDollarSign size={20} /><span><b>Türkiye Cumhuriyet Merkez Bankası döviz kurları</b><small>Resmî günlük döviz satış kurları · Türk lirası karşılığı</small></span></div><em>{data.fx.sourceDate}</em></div>
      <div className="currency-rate-grid tcmb-main-rates">
        {["USD", "EUR", "GBP"].map((code) => <article key={code}><span>{currencyLabels[code]} <em>{code} / TRY</em></span><b>{Number(data.fx.rates?.[code] ?? 0).toLocaleString("tr-TR", { minimumFractionDigits: 4, maximumFractionDigits: 4 })} ₺</b></article>)}
      </div>
      <p className="market-source-note"><i className={data.fx.live ? "live" : ""} /> Kaynak: {data.fx.sourceLabel}. Dövizli varlık ve borçların TL karşılığı bu kur verisiyle otomatik güncellenir.</p>
    </section>
    <section className="gold-rate-panel">
      <div className="gold-rate-heading"><div><Coins size={20} /><span><b>Altın ve ziynet referans değerleri</b><small>Ons spot fiyatı × TCMB USD/TRY kuru × standart saf altın ağırlığı</small></span></div><em>{data.fx.goldSourceDate}</em></div>
      <div className="gold-rate-grid">
        {goldCodes.map((code) => <article key={code}><span>{currencyLabels[code]}</span><b>{Number(data.references?.[code] || data.fx.goldRates?.[code] || 0) > 0 ? Number(data.references?.[code] || data.fx.goldRates?.[code]).toLocaleString("tr-TR", { maximumFractionDigits: 2 }) : "—"} ₺</b></article>)}
      </div>
      <p className="market-source-note"><i className={data.fx.goldLive ? "live" : ""} /> Kaynak: {data.fx.goldSourceLabel}. Bunlar kuyumcu satış fiyatı değil, iç finansal takip için teknik referans değerleridir. Firma yetkilisinin onayladığı özel fiyat varsa önceliklidir.</p>
    </section>
    <div className="treasury-actions"><button className="panel-primary" onClick={onBalance}><Plus size={16} /> Eldeki tutarı ekle</button><button className="panel-primary" onClick={onDebt}><Plus size={16} /> Elden borç ekle</button></div>
    <section className="treasury-grid">
      <article className="table-card"><div className="table-heading"><div><h3>Eldeki nakit, döviz ve altın</h3><p>Kasa, banka veya elde tutulan varlıklar</p></div><span>{data.balances.length} kayıt</span></div>{data.balances.length ? <div className="responsive-table"><table><thead><tr><th>Hesap</th><th>Orijinal tutar</th><th>Kur / fiyat</th><th>TL karşılığı</th></tr></thead><tbody>{data.balances.map((item) => <tr key={item.id}><td><b>{item.account_name}</b><small className="cell-note">{item.note}</small></td><td>{originalAmount(item.amount, item.currency)}</td><td>{item.rate_ready ? item.rate_used.toLocaleString("tr-TR", { maximumFractionDigits: 4 }) : <span className="rate-missing">Fiyat gerekli</span>}</td><td>{item.rate_ready ? <b>{formatMoney(item.tl_equivalent)}</b> : "—"}</td></tr>)}</tbody></table></div> : <EmptyState icon={Banknote} title="Henüz varlık girilmedi" text="Para veya altın birimini seçip tutarı eklediğinizde TL karşılığı burada görünür." />}</article>
      <article className="table-card"><div className="table-heading"><div><h3>Elden alınan borçlar</h3><p>Nakit, döviz ve ziynet borçları</p></div><span>{data.debts.length} kayıt</span></div><div className="responsive-table"><table><thead><tr><th>Kişi / kurum</th><th>Borç</th><th>TL karşılığı</th><th>Not</th></tr></thead><tbody>{data.debts.map((item) => <tr key={item.id}><td><b>{item.lender_name}</b></td><td>{originalAmount(item.amount, item.currency)}</td><td>{item.rate_ready ? <b>{formatMoney(item.tl_equivalent)}</b> : <span className="rate-missing">Fiyat girilmeli</span>}</td><td><small className="cell-note">{item.note || "—"}</small></td></tr>)}</tbody></table></div></article>
    </section>
    <p className="treasury-disclaimer"><ShieldCheck size={14} /> Döviz ve altın cinsinden varlıklarla borçların TL karşılığı, ekran açıldığında güncel kaynak verileriyle otomatik yeniden hesaplanır. Kur tarihi: {data.fx.sourceDate}. Altın zamanı: {data.fx.goldSourceDate}. Bu görünüm iç finansal analiz içindir; resmî muhasebe kaydı, alım-satım teklifi veya yatırım tavsiyesi değildir.</p>
  </>;
}

function ReportsView({ summaries }: { summaries: Summary[] }) {
  if (!summaries.length) return <EmptyState icon={Files} title="Henüz dönem özeti yok" text="İlk finans kaydı eklendiğinde yönetim özeti burada oluşur." />;
  const latest = summaries.at(-1)!;
  return <><section className="report-hero"><div><span>Yönetim özeti</span><h2>{latest.period}</h2><p>Bu rapor resmî muhasebe bilançosu değildir; karar vermeyi kolaylaştıran iç yönetim görünümüdür.</p></div><button className="outline-button" onClick={() => window.print()}><Download size={17} /> PDF olarak yazdır</button></section><section className="table-card"><div className="table-heading"><div><h3>Dönem karşılaştırması</h3><p>Temel finansal göstergeler</p></div></div><div className="responsive-table"><table><thead><tr><th>Dönem</th><th>Toplam limit</th><th>Toplam borç</th><th>Yapılandırma</th><th>Aylık ödeme</th><th>KMH borcu</th><th>Asgari ödeme</th></tr></thead><tbody>{summaries.map((item) => <tr key={item.id}><td><b>{item.period}</b></td><td>{formatMoney(item.total_limit)}</td><td>{formatMoney(item.total_debt)}</td><td>{formatMoney(item.restructuring)}</td><td>{formatMoney(item.monthly_payment)}</td><td>{formatMoney(item.overdraft_debt)}</td><td>{formatMoney(item.minimum_payment)}</td></tr>)}</tbody></table></div></section></>;
}

function FilesView({ files, organizationId, onUpload }: { files: FileItem[]; organizationId: string; onUpload: () => void }) {
  return <section className="files-panel"><div className="upload-zone" onClick={onUpload}><div><Upload size={25} /></div><h3>Dosya veya görsel yükleyin</h3><p>PDF, Excel, CSV, PNG, JPG veya WebP</p><small>Dosya türü ve gerçek içeriği yükleme öncesinde kontrol edilir.</small><button className="panel-primary">Dosya seç</button></div><div className="file-list"><h3>Son belgeler</h3>{files.length ? files.map((file) => <div className="file-list-row" key={file.id}><div className="file-icon"><FileSpreadsheet size={19} /></div><span><b>{file.file_name}</b><small>{file.full_name}</small></span><div className="file-actions"><a href={`/api/uploads/${file.id}?organizationId=${encodeURIComponent(organizationId)}`} target="_blank" rel="noreferrer">{file.content_type === "application/pdf" ? "PDF indir" : "Önizle"}</a><a href={`/api/uploads/${file.id}?organizationId=${encodeURIComponent(organizationId)}&download=1`}><Download size={15} /> İndir</a></div></div>) : <EmptyState icon={Files} title="Henüz belge yüklenmedi" text="Dekont, tablo, şirket görseli ve destekleyici belgeleri burada saklayabilirsiniz." />}</div></section>;
}

function CompanyView({ organization, profile, organizationId, canManage, onEdit, onReload, onError }: { organization: Organization; profile: CompanyProfile; organizationId: string; canManage: boolean; onEdit: () => void; onReload: (msg: string) => Promise<void>; onError: (msg: string) => void }) {
  const logoInputRef = useRef<HTMLInputElement>(null);
  const [logoBusy, setLogoBusy] = useState(false);

  async function handleLogoUpload(file: File) {
    setLogoBusy(true);
    onError("");
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch("/api/organization/logo", {
        method: "POST",
        headers: { "X-Organization-Id": organizationId },
        body: form,
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(json.error || "Logo yüklenemedi.");
      await onReload("Kurumsal logo güncellendi.");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Logo yüklenemedi.");
    } finally {
      setLogoBusy(false);
      if (logoInputRef.current) logoInputRef.current.value = "";
    }
  }

  async function handleLogoDelete() {
    setLogoBusy(true);
    onError("");
    try {
      const res = await fetch("/api/organization/logo", {
        method: "DELETE",
        headers: { "X-Organization-Id": organizationId },
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(json.error || "Logo kaldırılamadı.");
      await onReload("Kurumsal logo kaldırıldı.");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Logo kaldırılamadı.");
    } finally {
      setLogoBusy(false);
    }
  }

  const items = [
    ["Ticari unvan", profile?.legal_name], ["Faaliyet alanı", profile?.sector], ["Vergi dairesi", profile?.tax_office],
    ["Vergi numarası", profile?.tax_number], ["MERSİS numarası", profile?.mersis_number], ["Ticaret sicil no", profile?.trade_registry_number],
    ["Yetkili imza", [profile?.signatory_name, profile?.signatory_title].filter(Boolean).join(" · ") || undefined],
    ["Banka / IBAN", [profile?.bank_name, profile?.iban].filter(Boolean).join(" · ") || undefined],
    ["Kurumsal renk", profile?.brand_color || undefined],
    ["Telefon", profile?.phone], ["E-posta", profile?.email], ["İnternet sitesi", profile?.website], ["Adres", profile?.address],
  ];
  return <section className="company-panel">
    <div className="company-profile-head">
      <div className="company-avatar">
        {profile?.logo_data_url
          ? <img src={profile.logo_data_url} alt={profile.legal_name || organization.name} style={{ maxWidth: 56, maxHeight: 56, objectFit: "contain", borderRadius: 6 }} />
          : <Building2 size={30} />}
      </div>
      <div>
        <span>{organization.kind === "business" ? "FİRMA PROFİLİ" : "BİREYSEL PROFİL"}</span>
        <h2>{profile?.legal_name || organization.name}</h2>
        <p>{profile?.about || "Profil bilgileri henüz tamamlanmadı."}</p>
      </div>
      {canManage && <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <input ref={logoInputRef} hidden type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => e.target.files?.[0] && void handleLogoUpload(e.target.files[0])} />
        <button type="button" className="outline-button" disabled={logoBusy} onClick={() => logoInputRef.current?.click()}><Upload size={15} /> {profile?.logo_data_url ? "Logoyu değiştir" : "Logo yükle"}</button>
        {profile?.logo_data_url && <button type="button" className="outline-button" disabled={logoBusy} onClick={() => void handleLogoDelete()}><Trash2 size={15} /> Logoyu kaldır</button>}
        <button type="button" className="panel-primary" onClick={onEdit}><Settings size={16} /> Bilgileri düzenle</button>
      </div>}
    </div>
    <IbanApproval organizationId={organizationId} onDone={onReload} onError={onError} />
    <div className="company-info-grid">{items.map(([label, value]) => <div key={label}><span>{label}</span><b>{value || "Henüz girilmedi"}</b></div>)}</div>
    <div className="company-privacy"><ShieldCheck size={19} /><span><b>Şirkete özel kayıt</b>Bu bilgiler yalnızca bu çalışma alanına erişimi olan kişiler ve Teksanor platform yetkilileri tarafından görülebilir. Yüklenen logo (PNG/JPEG/WebP, maks. 512 KB) resmi hak ediş çıktılarına otomatik eklenir.</span></div>
  </section>;
}

type IbanState = { pending: { id: string; previousIban: string; newIban: string | null; newBankName: string | null; note: string; requestedBy: string | null; mine: boolean; canDecide: boolean } | null; otherManagers: number };

/** Bekleyen IBAN değişikliği: isteyen görür ve geri çeker, başka bir firma yöneticisi karar verir. */
function IbanApproval({ organizationId, onDone, onError }: { organizationId: string; onDone: (msg: string) => Promise<void>; onError: (msg: string) => void }) {
  const [state, setState] = useState<IbanState | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const response = await fetch("/api/organization/iban", { cache: "no-store", headers: { "X-Organization-Id": organizationId } }).catch(() => null);
    setState(response?.ok ? await response.json() as IbanState : null);
  }, [organizationId]);
  useEffect(() => { void load(); }, [load]);
  async function decide(action: string, done: string) {
    setBusy(true); onError("");
    const response = await fetch("/api/organization/iban", { method: "POST", headers: { "Content-Type": "application/json", "X-Organization-Id": organizationId }, body: JSON.stringify({ id: state?.pending?.id, action }) }).catch(() => null);
    const result = await response?.json().catch(() => ({})) as { error?: string } | undefined;
    if (response?.ok) await onDone(done); else onError(result?.error ?? "Bağlantı kurulamadı. Yeniden deneyin.");
    await load(); setBusy(false);
  }
  const pending = state?.pending;
  if (!pending) return null;
  return <div className="iban-approval" role="status">
    <b>IBAN değişikliği onay bekliyor</b>
    <p>{pending.previousIban} → {pending.newIban ? pending.newIban.replace(/(.{4})/g, "$1 ").trim() : "IBAN silinecek"}{pending.newBankName ? ` · ${pending.newBankName}` : ""}</p>
    <p>İsteyen: {pending.requestedBy ?? "Bilinmiyor"} · Teyit notu: {pending.note}</p>
    {pending.canDecide && <div><button type="button" className="panel-primary" disabled={busy} onClick={() => void decide("approve", "IBAN değişikliği onaylandı.")}>Teyit ettim, onayla</button> <button type="button" className="outline-button" disabled={busy} onClick={() => void decide("reject", "IBAN değişikliği reddedildi.")}>Reddet</button></div>}
    {pending.mine && <><p>{state.otherManagers ? "Başka bir firma yöneticisi onaylayana kadar eski IBAN geçerlidir." : "Onay için firmada ikinci bir yönetici gerekir. Kullanıcılar ekranından yönetici ekleyin; o zamana kadar eski IBAN geçerlidir."}</p><button type="button" className="outline-button" disabled={busy} onClick={() => void decide("cancel", "IBAN değişikliği geri çekildi.")}>İsteği geri çek</button></>}
  </div>;
}

function UsersView({ onAdd }: { onAdd: () => void }) { return <section className="users-panel"><div className="users-illustration"><Users size={34} /></div><h2>Göreve göre kontrollü erişim</h2><p>Firma sahibi, üst yönetim, birim yöneticisi, finans, insan kaynakları, bilgi işlem ve çalışan profilleri yalnızca görevleri için gerekli şirket alanlarını görür.</p><div className="role-grid"><div><ShieldCheck /><b>Firma yönetimi</b><span>Firma verilerini ve ekip yetkilerini yönetir; başka şirketlerin kayıtlarına erişemez.</span></div><div><Database /><b>Departman çalışanı</b><span>Kendi görevi ve iş birimi için tanımlanan ekranlarda çalışır. Kritik finans ve kullanıcı yönetimi kapalıdır.</span></div></div><button className="panel-primary" onClick={onAdd}><UserPlus size={17} /> Kullanıcı oluştur</button></section>; }

function EmptyState({ icon: Icon, title, text }: { icon: typeof Files; title: string; text: string }) { return <div className="empty-state"><Icon size={26} /><b>{title}</b><p>{text}</p></div>; }

type ModalType = "payment" | "expense" | "user" | "balance" | "manualDebt" | "rates" | "password" | "company" | "project";

function EntryModal({ type, latestPeriod, payment, treasury, profile, organizationId, close, complete, setError }: { type: ModalType; latestPeriod: string; payment: Payment | null; treasury: TreasuryData | null; profile: CompanyProfile; organizationId: string; close: () => void; complete: (text: string) => Promise<void>; setError: (text: string) => void }) {
  const [saving, setSaving] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); setError("");
    const form = new FormData(event.currentTarget); const payload = Object.fromEntries(form.entries());
    if (type === "password" && payload.newPassword !== payload.confirmPassword) {
      setSaving(false); setError("Yeni parolalar birbiriyle aynı olmalıdır."); return;
    }
    const endpoint = type === "project" ? "/api/projects" : type === "payment" ? payment ? `/api/payments/${payment.id}` : "/api/payments" : type === "expense" ? "/api/expenses" : type === "user" ? "/api/users" : type === "password" ? "/api/auth/password" : type === "company" ? "/api/organization" : "/api/treasury";
    if (type === "balance") payload.action = "balance";
    if (type === "manualDebt") payload.action = "debt";
    if (type === "rates") payload.action = "rates";
    const response = await fetch(endpoint, { method: type === "payment" && payment ? "PATCH" : "POST", headers: { "Content-Type": "application/json", "X-Organization-Id": organizationId }, body: JSON.stringify(payload) });
    const result = await response.json() as { error?: string; ibanPending?: boolean };
    setSaving(false);
    if (!response.ok) { setError(result.error ?? "Kayıt eklenemedi."); close(); return; }
    await complete(type === "payment" && payment ? "Finans kaydı ve ilgili ayın özeti güncellendi." : type === "project" ? "Proje çalışma alanına eklendi." : type === "user" ? "Kullanıcı oluşturuldu." : type === "rates" ? "Altın referans fiyatları güncellendi." : type === "password" ? "Parolanız güvenle değiştirildi." : type === "company" ? result.ibanPending ? "Bilgiler kaydedildi. IBAN değişikliği ikinci yönetici onayını bekliyor." : "Firma bilgileri güncellendi." : "Kayıt doğrudan sisteme eklendi.");
  }
  const headings: Record<ModalType, [string, string]> = {
    payment: ["FİNANS KAYDI", payment ? "Ödeme veya borç kaydını düzenle" : "Yeni ödeme veya borç"], expense: ["GİDER KAYDI", "Yeni gider"],
    user: ["KULLANICI", "Yeni kullanıcı oluştur"], balance: ["ELDEKİ VARLIK", "Nakit veya döviz ekle"],
    manualDebt: ["ELDEN BORÇ", "Elden alınan borç ekle"], rates: ["REFERANS FİYAT", "Altın TL karşılıklarını güncelle"],
    password: ["HESAP GÜVENLİĞİ", "Parolanızı değiştirin"],
    company: ["KURUMSAL PROFİL", "Firma bilgilerini düzenleyin"],
    project: ["PROJE PORTFÖYÜ", "Yeni proje oluşturun"],
  };
  useModalKeys(close);
  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && close()}><form className="entry-modal" role="dialog" aria-modal="true" onSubmit={submit}><div className="modal-head"><div><span>{headings[type][0]}</span><h2>{headings[type][1]}</h2></div><button type="button" onClick={close} aria-label="Pencereyi kapat"><X size={19} /></button></div>{type === "payment" && <PaymentFields period={latestPeriod} payment={payment} />}{type === "expense" && <ExpenseFields period={latestPeriod} />}{type === "user" && <UserFields />}{type === "balance" && <BalanceFields />}{type === "manualDebt" && <ManualDebtFields />}{type === "rates" && <RateFields references={treasury?.references ?? {}} />}{type === "password" && <PasswordFields />}{type === "company" && <CompanyFields profile={profile} />}{type === "project" && <ProjectFields />}<div className="modal-actions"><button className="outline-button" type="button" onClick={close}>Vazgeç</button><button className="panel-primary" disabled={saving}>{saving ? "Kaydediliyor..." : type === "password" ? "Parolayı değiştir" : "Kaydı tamamla"}</button></div></form></div>;
}

function ProjectFields() { return <div className="form-grid"><label className="full"><span>Proje adı</span><input name="name" placeholder="Örn. Üretim hattı veri izleme sistemi" required /></label><label><span>Proje kodu</span><input name="code" placeholder="Örn. PRJ-2026-01" /></label><label><span>İş birimi</span><select name="department" required>{departmentCatalog.map((department) => <option key={department.name}>{department.name}</option>)}</select></label><label><span>Proje sorumlusu</span><input name="ownerName" placeholder="Ad soyad veya ekip" /></label><label><span>Durum</span><select name="status"><option value="planning">Planlama</option><option value="active">Devam ediyor</option><option value="on_hold">Beklemede</option><option value="completed">Tamamlandı</option></select></label><label><span>Öncelik</span><select name="priority"><option value="normal">Normal</option><option value="high">Yüksek</option><option value="critical">Kritik</option><option value="low">Düşük</option></select></label><label><span>Başlangıç tarihi</span><input name="startDate" type="date" /></label><label><span>Hedef tarih</span><input name="targetDate" type="date" /></label><label><span>Planlanan bütçe</span><div className="money-input"><input name="budget" type="number" min="0" step="0.01" /><em>₺</em></div></label><label><span>İlerleme (%)</span><input name="progress" type="number" min="0" max="100" defaultValue="0" /></label><label className="full"><span>Kapsam ve beklenen sonuç</span><textarea name="description" rows={4} placeholder="Projenin amacı, teslim edilecek işler ve başarı ölçütleri..." /></label></div>; }

function PaymentFields({ period, payment }: { period: string; payment: Payment | null }) { return <div className="form-grid"><label><span>Dönem / ay</span><input name="period" defaultValue={payment?.period ?? period} placeholder="Örn. Ağustos 2026" required /></label><label><span>Kişi / sorumlu</span><input name="ownerName" defaultValue={payment?.owner_name ?? ""} placeholder="Örn. Finans sorumlusu" required /></label><label><span>Banka</span><input name="bankName" defaultValue={payment?.bank_name ?? ""} placeholder="Örn. Garanti" required /></label><label><span>Hesap veya kart adı</span><input name="accountName" defaultValue={payment?.account_name ?? ""} placeholder="Örn. Kredi kartı" required /></label><MoneyInput name="totalLimit" label="Toplam limit" value={payment?.total_limit} /><MoneyInput name="totalDebt" label="Toplam borç" value={payment?.total_debt} /><MoneyInput name="paidAmount" label="Ödenen tutar" value={payment?.paid_amount} /><label><span>Ödeme durumu</span><select name="paymentStatus" defaultValue={payment?.payment_status ?? "planned"}><option value="planned">Planlandı</option><option value="partial">Kısmi ödendi</option><option value="paid">Ödendi</option><option value="overdue">Gecikti</option></select></label><label><span>Ödendiği tarih</span><input type="date" name="paidAt" defaultValue={payment?.paid_at ?? ""} /></label><MoneyInput name="restructuring" label="Yapılandırma" value={payment?.restructuring} /><MoneyInput name="monthlyPayment" label="Aylık ödeme" value={payment?.monthly_payment} /><MoneyInput name="nextInstallment" label="Gelecek dönem taksit" value={payment?.next_installment} /><MoneyInput name="overdraftDebt" label="KMH borcu" value={payment?.overdraft_debt} /><MoneyInput name="overdraftLimit" label="KMH limiti" value={payment?.overdraft_limit} /><MoneyInput name="minimumPayment" label="Asgari ödeme" value={payment?.minimum_payment} /><label><span>Son ödeme tarihi</span><input type="date" name="dueDate" defaultValue={payment?.due_date ?? ""} /></label><label className="full"><span>Önemli not</span><textarea name="importantNote" rows={3} defaultValue={payment?.important_note ?? ""} placeholder="Gecikme, ödeme planı veya takip notu..." /></label><div className="full form-help">Ödenen tutar toplam borçtan düşülür; kalan borç, dönem özeti ve Excel çıktısı otomatik güncellenir.</div></div>; }
function MoneyInput({ name, label, value }: { name: string; label: string; value?: number }) { return <label><span>{label}</span><div className="money-input"><input name={name} type="number" min="0" step="0.01" defaultValue={value ?? ""} placeholder="0" /><em>₺</em></div></label>; }
function ExpenseFields({ period }: { period: string }) { return <div className="form-grid"><label><span>Dönem</span><input name="period" defaultValue={period} required /></label><label><span>Kişi / sorumlu</span><input name="ownerName" required /></label><label><span>Kategori</span><select name="category" required><option>Kira</option><option>Fatura</option><option>Mutfak</option><option>Yakıt</option><option>Şirket harcaması</option><option>Diğer</option></select></label><label><span>Tutar</span><div className="money-input"><input name="amount" type="number" min="0" step="0.01" required /><em>₺</em></div></label><label className="full"><span>Açıklama</span><input name="description" placeholder="Giderin kısa açıklaması" required /></label><label><span>Ödeme tarihi</span><input name="dueDate" type="date" /></label></div>; }
function UserFields() { return <div className="form-grid"><Field label="Kullanıcı adı" required><input name="username" pattern="[a-zA-Z0-9._-]{3,32}" placeholder="Örn. bilgi.islem" required /></Field><Field label="Görünen ad" required><input name="fullName" placeholder="Örn. Bilgi İşlem Uzmanı" required /></Field><Field label="Geçici parola (en az 10 karakter)" required><input name="password" type="password" minLength={10} maxLength={128} required /></Field><label><span>Erişim profili</span><select name="accessProfile" defaultValue="employee"><option value="employee">Çalışan</option><option value="manager">Birim yöneticisi</option><option value="finance">Finans ekibi</option><option value="hr">İnsan kaynakları</option><option value="it">Bilgi işlem</option><option value="ceo">Üst yönetim / CEO</option><option value="company_admin">Firma yöneticisi</option></select></label><label><span>Departman</span><select name="department"><option value="">Departman belirtilmedi</option>{departmentCatalog.map((department) => <option key={department.name}>{department.name}</option>)}</select></label><label><span>Görev unvanı</span><input name="jobRole" placeholder="Örn. Bilgi İşlem Uzmanı" /></label><input type="hidden" name="role" value="user" /><div className="full form-help">Bilgi işlem profili şirketin operasyon, proje, sistem, belge ve otomasyon alanlarını görür; finans, ücret ve platform yöneticiliği yetkisi almaz. Geçici parolayı güvenli kanaldan paylaşın ve ilk kullanımda değiştirin.</div></div>; }
function PasswordFields() { return <div className="form-grid"><label className="full"><span>Mevcut parola</span><input name="currentPassword" type="password" autoComplete="current-password" required /></label><label><span>Yeni parola</span><input name="newPassword" type="password" minLength={10} maxLength={128} autoComplete="new-password" required /></label><label><span>Yeni parola tekrar</span><input name="confirmPassword" type="password" minLength={10} maxLength={128} autoComplete="new-password" required /></label><div className="full form-help">Yeni parolanız en az 10 karakter olmalı. Değişiklikten sonra diğer cihazlardaki oturumlar kapatılır.</div></div>; }
function CurrencyOptions() { return <>{fiatCodes.map((code) => <option key={code} value={code}>{currencyLabels[code]} ({code})</option>)}<optgroup label="Altın ve ziynet">{goldCodes.map((code) => <option key={code} value={code}>{currencyLabels[code]}</option>)}</optgroup></>; }
function BalanceFields() { return <div className="form-grid"><label><span>Hesap / kasa adı</span><input name="accountName" placeholder="Örn. Merkez kasa" required /></label><label><span>Para veya altın birimi</span><select name="currency"><CurrencyOptions /></select></label><label><span>Tutar / adet</span><input name="amount" type="number" min="0.01" step="0.01" required /></label><label><span>İsteğe bağlı özel TL kuru / fiyatı</span><input name="manualRate" type="number" min="0" step="0.0001" placeholder="Boşsa TCMB veya altın referansı" /></label><label className="full"><span>Not</span><input name="note" placeholder="İsteğe bağlı açıklama" /></label><div className="full form-help">Dövizlerde TCMB satış kuru otomatik kullanılır. Altın için firma yetkilisinin kaydettiği fiyat veya bu alandaki özel fiyat kullanılır.</div></div>; }
function ManualDebtFields() { return <div className="form-grid"><label><span>Borç alınan kişi / kurum</span><input name="lenderName" required /></label><label><span>Borç türü</span><select name="debtType"><option value="cash">Nakit / döviz</option><option value="gold">Altın / ziynet</option><option value="other">Diğer</option></select></label><label><span>Para veya altın birimi</span><select name="currency"><CurrencyOptions /></select></label><label><span>Miktar / adet</span><input name="amount" type="number" min="0.01" step="0.01" required /></label><label><span>Bu kayda özel TL birim fiyatı</span><input name="manualRate" type="number" min="0" step="0.0001" placeholder="Boşsa otomatik kur/referans" /></label><label><span>Vade</span><input name="dueDate" type="date" /></label><label className="full"><span>Not</span><textarea name="note" rows={3} placeholder="Borç açıklaması veya ödeme planı" /></label></div>; }
function RateFields({ references }: { references: Record<string, number> }) { return <div className="form-grid">{[["gramGold", "GRAM_GOLD"], ["quarterGold", "QUARTER_GOLD"], ["halfGold", "HALF_GOLD"], ["fullGold", "FULL_GOLD"], ["republicGold", "REPUBLIC_GOLD"], ["ataGold", "ATA_GOLD"], ["bracelet22kGram", "BRACELET_22K_GRAM"]].map(([name, code]) => <label key={code}><span>{currencyLabels[code]} TL birim fiyatı</span><input name={name} type="number" min="0" step="0.01" defaultValue={references[code] || ""} placeholder="Güncel satış fiyatı" /></label>)}<div className="full form-help">Altın için tek ve resmî bir muhasebe kuru bulunmadığından, kullandığınız kuyumcu veya banka satış fiyatını referans olarak girin.</div></div>; }
function CompanyFields({ profile }: { profile: CompanyProfile }) { return <div className="form-grid"><label className="full"><span>Ticari unvan</span><input name="legalName" defaultValue={profile?.legal_name ?? ""} /></label><label><span>Faaliyet alanı</span><input name="sector" defaultValue={profile?.sector ?? ""} placeholder="Örn. Mühendislik ve taahhüt" /></label><label><span>Vergi dairesi</span><input name="taxOffice" defaultValue={profile?.tax_office ?? ""} /></label><label><span>Vergi numarası</span><input name="taxNumber" defaultValue={profile?.tax_number ?? ""} inputMode="numeric" /></label><label><span>MERSİS numarası</span><input name="mersisNumber" defaultValue={profile?.mersis_number ?? ""} inputMode="numeric" /></label><label><span>Ticaret sicil numarası</span><input name="tradeRegistryNumber" defaultValue={profile?.trade_registry_number ?? ""} /></label><label><span>Yetkili adı soyadı</span><input name="signatoryName" defaultValue={profile?.signatory_name ?? ""} placeholder="Örn. Ahmet Yılmaz" /></label><label><span>Yetkili unvanı</span><input name="signatoryTitle" defaultValue={profile?.signatory_title ?? ""} placeholder="Örn. Genel Müdür" /></label><label><span>Banka adı</span><input name="bankName" defaultValue={profile?.bank_name ?? ""} placeholder="Örn. T.C. Ziraat Bankası" /></label><label><span>IBAN</span><input name="iban" defaultValue={profile?.iban ?? ""} placeholder="TR330006100519786457841326" /></label><label className="full"><span>IBAN değişiklik doğrulama notu</span><input name="ibanConfirmationNote" placeholder="IBAN değişiyorsa zorunlu (en az 10 karakter, örn. Yetkili telefon teyidi)" /></label><label><span>Kurumsal renk (Hex)</span><input name="brandColor" defaultValue={profile?.brand_color ?? ""} placeholder="#0A172A" pattern="#[0-9A-Fa-f]{6}" /></label><label><span>Telefon</span><input name="phone" defaultValue={profile?.phone ?? ""} type="tel" /></label><label><span>E-posta</span><input name="email" defaultValue={profile?.email ?? ""} type="email" /></label><label className="full"><span>İnternet sitesi</span><input name="website" defaultValue={profile?.website ?? ""} placeholder="https://..." /></label><label className="full"><span>Adres</span><textarea name="address" defaultValue={profile?.address ?? ""} rows={3} /></label><label className="full"><span>Kısa şirket tanıtımı</span><textarea name="about" defaultValue={profile?.about ?? ""} rows={4} placeholder="Şirketinizi sade ve gerçek bilgilerle tanıtın." /></label><div className="full form-help">Resmî kayıt yoksa vergi, MERSİS, sicil ve IBAN alanlarını boş bırakabilirsiniz. IBAN değişiminde doğrulama notu zorunludur.</div></div>; }


// Yönetim merkezi: kullanıcı erişimleri, veri yönetimi ve (platform yöneticisi için) firma araçları ayrı sekmelerde.
// Önceden kenar çubuğunda sarı bağlantılar olarak duruyordu ve menü bütünlüğünü bozuyordu.
function AdminCenter({ canManage, platformAdmin, organizationName, onAddUser, onOpenPlatform, platform }: {
  canManage: boolean; platformAdmin: boolean; organizationName: string; onAddUser: () => void; onOpenPlatform: () => void; platform: ReactNode;
}) {
  const tabs = [
    ...(canManage ? [{ id: "access", label: "Kullanıcılar ve erişim" }, { id: "data", label: "Veri yönetimi" }] : []),
    ...(platformAdmin ? [{ id: "platform", label: "Platform" }] : []),
  ];
  const [tab, setTab] = useState(tabs[0]?.id ?? "access");
  useEffect(() => { if (tab === "platform") onOpenPlatform(); }, [tab]); // eslint-disable-line react-hooks/exhaustive-deps
  return <section className="admin-center">
    <div className="admin-tabs" role="tablist" aria-label="Yönetim bölümleri">
      {tabs.map((item) => <button key={item.id} type="button" role="tab" aria-selected={tab === item.id} className={tab === item.id ? "active" : ""} onClick={() => setTab(item.id)}>{item.label}</button>)}
    </div>
    {tab === "access" && <div className="admin-grid">
      <article><Users size={22} /><h3>Kullanıcı erişimleri</h3><p>{organizationName} ekibinin hesapları, rolleri ve birimleri. Hesap açma/kapama, parola sıfırlama ve oturum kapatma.</p><a className="panel-primary" href="/kullanicilar">Erişim listesini aç <ArrowRight size={16} /></a></article>
      <article><UserPlus size={22} /><h3>Yeni kullanıcı</h3><p>Rol ve birim seçerek ekip üyesi ekleyin. Çalışan yalnız kendisine ve birimine yönlendirilen işleri görür.</p><button type="button" className="outline-button" onClick={onAddUser}><Plus size={16} /> Kullanıcı ekle</button></article>
      <article><ShieldCheck size={22} /><h3>Yetki kuralları</h3><p>İş açma yetkisi birime göredir: birim sorumlusu süreç başlatır, çalışan yalnız açık talep türlerini kullanır. Talep eden kendi talebini onaylayamaz.</p><a className="outline-button" href="/birimler">Birimleri incele</a></article>
    </div>}
    {tab === "data" && <div className="admin-grid">
      <article><Database size={22} /><h3>Veri yönetimi</h3><p>Saklama politikaları, ilgili kişi başvuruları ve dışa aktarma kayıtları.</p><a className="panel-primary" href="/veri-yonetimi">Veri yönetimini aç <ArrowRight size={16} /></a></article>
      <article><Files size={22} /><h3>İşlem geçmişi</h3><p>Kim, ne zaman, hangi kaydı değiştirdi; şirket merkezindeki son faaliyetler ve kayıt detaylarında görünür.</p></article>
    </div>}
    {tab === "platform" && <div className="admin-platform">
      <div className="admin-grid">
        <article><Building2 size={22} /><h3>Firma gözünden gör</h3><p>Destek için bir firmanın panelini salt okunur açın. Değişiklik yapılamaz; her açılış gerekçesiyle kayda geçer.</p></article>
        <article><Factory size={22} /><h3>Örnek işletme</h3><p>Kurgusal verilerle dolu bir tanıtım firması oluşturun; gerçek müşteri verisi içermez.</p><a className="outline-button" href="/ornek-isletme"><Plus size={16} /> Örnek işletme oluştur</a></article>
      </div>
      {platform}
    </div>}
  </section>;
}
