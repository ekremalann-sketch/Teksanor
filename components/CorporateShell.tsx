"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import {
  AlertOctagon, BarChart3, Bot, BriefcaseBusiness, Building2, CalendarCheck2, CalendarRange, CheckSquare, ClipboardCheck, Factory, FileSpreadsheet, Files,
  KeyRound, Landmark, LayoutDashboard, LogOut, MapPin, Menu, Package, Shield, ShieldCheck, ShoppingCart, UserPlus, UserRound, Users, Users2, Wallet, WalletCards,
  Workflow, Wrench, X, Zap, type LucideIcon,
} from "lucide-react";
import type { AccessProfile } from "@/lib/access-rules";
import { navigationFor, serviceTabs, type NavIcon } from "@/lib/navigation";
import { rememberOrganization, signOut } from "@/lib/org-client";
import { NotificationBell } from "./shell/NotificationBell";
import { useDismiss } from "./shell/useDismiss";
import { useShellContext } from "./shell/useShellContext";

export type CorporateShellTab = { href: string; label: string };
export type CorporateShellProps = {
  /** Menüde işaretlenecek adres; panel ekranlarında "/panel#panel=…". */
  activeHref: string;
  title: string;
  moduleBadge?: string;
  organizationName?: string | null;
  subTabs?: CorporateShellTab[];
  topbarActions?: ReactNode;
  /** Panel içi geçişler sayfayı yeniden yüklemeden yapılır. */
  onPanel?: (panel: string) => void;
  /** Yöneticinin "rol gözünden" önizlemesi: yalnız menüyü değiştirir. */
  previewAs?: { profile: AccessProfile; viewModules: readonly string[] } | null;
  /** Firma değişince menü bilgisi yeniden alınır. */
  revision?: string;
  children: ReactNode;
};

const ICONS: Record<NavIcon, LucideIcon> = {
  home: LayoutDashboard, service: Wrench, calendar: CalendarRange, customers: UserPlus, progress: FileSpreadsheet, accounting: Landmark, reports: BarChart3,
  stock: Package, cash: Wallet, forms: ClipboardCheck, stages: Workflow, assets: Factory, maintenance: CalendarCheck2, tasks: CheckSquare, orders: Wrench, visits: MapPin,
  projects: BriefcaseBusiness, procurement: ShoppingCart, hr: Users2, risks: AlertOctagon, files: Files, automations: Zap, agents: Bot, expenses: WalletCards,
  departments: Building2, company: Building2, users: Users, privacy: ShieldCheck, admin: Shield, security: KeyRound,
};

/** Servis ekranları bu işaretle kendi sekmelerini ister; hangi sekmelerin görüneceğini kişinin yetkisi belirler. */
export const SERVIS_SUB_TABS: CorporateShellTab[] = [];

function withOrganizationQuery(href: string, organizationId: string): string {
  if (!organizationId) return href;
  const [path, hash] = href.split("#");
  return `${path}${path.includes("?") ? "&" : "?"}organizationId=${encodeURIComponent(organizationId)}${hash ? `#${hash}` : ""}`;
}

export default function CorporateShell({ activeHref, title, moduleBadge, organizationName, subTabs, topbarActions, onPanel, previewAs, revision, children }: CorporateShellProps) {
  const context = useShellContext(revision);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [orgQuery, setOrgQuery] = useState("");
  const [loggingOut, setLoggingOut] = useState(false);
  const account = useRef<HTMLDivElement>(null);
  useDismiss(account, accountOpen, () => setAccountOpen(false));

  // Adres çubuğunda firma seçiliyse modüller arasında korunur.
  useEffect(() => { setOrgQuery(new URLSearchParams(window.location.search).get("organizationId") || ""); }, []);

  useEffect(() => {
    if (!drawerOpen) return;
    const previousOverflow = document.body.style.overflow;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") setDrawerOpen(false); };
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKeyDown);
    return () => { document.body.style.overflow = previousOverflow; window.removeEventListener("keydown", onKeyDown); };
  }, [drawerOpen]);

  const groups = useMemo(() => context ? navigationFor({
    ...context.access, ...(previewAs ?? {}), sector: context.sector, organizationKind: context.organization.kind,
    canManage: context.canManage && !previewAs, platformAdmin: context.user.platformAdmin, viewAs: context.organization.viewAs,
  }) : [], [context, previewAs]);
  const tabs = subTabs === SERVIS_SUB_TABS ? serviceTabs(groups) : subTabs ?? [];
  const activeGroup = groups.find((group) => group.items.some((item) => item.href === activeHref));
  const home = context?.home ?? "/panel";
  const name = organizationName ?? context?.organization.name;

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    await signOut("/giris");
  }
  function openPanel(event: MouseEvent, href: string) {
    setDrawerOpen(false);
    const panel = href === "/panel" ? "overview" : href.startsWith("/panel#panel=") ? href.slice(13) : null;
    if (!onPanel || !panel || event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    onPanel(panel);
  }
  function accountSecurity(hash = "") {
    const back = typeof window === "undefined" ? "/panel" : window.location.pathname + window.location.search + window.location.hash;
    return `/hesap-guvenligi?returnTo=${encodeURIComponent(back)}${hash}`;
  }

  return (
    <div className="cs-shell">
      <aside className={`cs-sidebar ${drawerOpen ? "open" : ""}`} aria-label="Kurumsal modül menüsü">
        <div className="cs-brand">
          <Link className="cs-brand-link" href={withOrganizationQuery(home, orgQuery)} aria-label="Teksanor ana sayfa" onClick={(event) => openPanel(event, home)}>
            <img src="/assets/teksanor-logo.webp" alt="Teksanor" decoding="async" />
          </Link>
          <button type="button" className="cs-close-btn" onClick={() => setDrawerOpen(false)} aria-label="Menüyü kapat"><X size={18} aria-hidden="true" /></button>
        </div>

        {name && <div className="cs-org-pill">
          <small>Çalışma alanı</small>
          {context && context.organizations.length > 1 && !context.organization.viewAs
            ? <select aria-label="Çalışma alanı seç" value={context.organization.id} onChange={(event) => { rememberOrganization(event.target.value); window.location.assign(withOrganizationQuery("/panel", event.target.value)); }}>
                {context.organizations.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
              </select>
            : <strong title={name}>{name}</strong>}
        </div>}

        <nav className="cs-nav" aria-label="Çalışma alanı modülleri">
          {groups.map((group) => {
            const links = group.items.map((item) => {
              const Icon = ICONS[item.icon];
              const isActive = item.href === activeHref;
              return <Link key={item.href} href={item.href === "/hesap-guvenligi" ? accountSecurity() : withOrganizationQuery(item.href, orgQuery)} className={`cs-nav-link ${isActive ? "active" : ""}`} aria-current={isActive ? "page" : undefined} onClick={(event) => openPanel(event, item.href)}>
                <Icon size={18} aria-hidden="true" /><span>{item.label}</span>
              </Link>;
            });
            return group.collapsed
              ? <details key={`${group.label}:${group === activeGroup}`} className="cs-nav-group" open={group === activeGroup}><summary className="cs-nav-label">{group.label}</summary>{links}</details>
              : <div key={group.label} className="cs-nav-group"><span className="cs-nav-label">{group.label}</span>{links}</div>;
          })}
        </nav>

        <div className="cs-sidebar-foot">
          <button type="button" className="cs-sidebar-logout" disabled={loggingOut} onClick={() => void handleLogout()}>
            <LogOut size={17} aria-hidden="true" /><span>{loggingOut ? "Çıkış yapılıyor…" : "Çıkış Yap"}</span>
          </button>
        </div>
      </aside>

      {drawerOpen && <button type="button" className="cs-backdrop" onClick={() => setDrawerOpen(false)} aria-label="Menüyü kapat" />}

      <div className="cs-main">
        <header className="cs-topbar">
          <div className="cs-topbar-left">
            <button type="button" className="cs-menu-btn" onClick={() => setDrawerOpen(true)} aria-label="Modül menüsünü aç" aria-expanded={drawerOpen}><Menu size={20} aria-hidden="true" /></button>
            <nav className="cs-breadcrumb" aria-label="Konum yolu">
              {activeGroup && activeHref !== home && <><Link href={withOrganizationQuery(home, orgQuery)} onClick={(event) => openPanel(event, home)}>Ana sayfa</Link><span className="cs-breadcrumb-sep" aria-hidden="true">/</span></>}
              {moduleBadge && moduleBadge !== title && <><span className="cs-breadcrumb-mid">{moduleBadge}</span><span className="cs-breadcrumb-sep mid" aria-hidden="true">/</span></>}
              <span className="cs-breadcrumb-current">{title}</span>
            </nav>
          </div>
          <div className="cs-topbar-right">
            {topbarActions}
            {context && <NotificationBell organizationId={context.organization.id} />}
            <div className="cs-pop" ref={account}>
              <button type="button" className="cs-icon-btn" aria-label="Hesap menüsü" title="Hesap menüsü" aria-expanded={accountOpen} onClick={() => setAccountOpen((value) => !value)}><UserRound size={19} aria-hidden="true" /></button>
              {accountOpen && <div className="cs-popover cs-account" role="region" aria-label="Hesap menüsü">
                {context && <div className="cs-account-who"><b>{context.user.fullName}</b><small>{context.user.username} · {context.access.label}</small></div>}
                <a href={accountSecurity()}><KeyRound size={18} aria-hidden="true" />Hesap Güvenliği</a>
                <a href={accountSecurity("#parola")}><ShieldCheck size={18} aria-hidden="true" />Parolayı değiştir</a>
                <button type="button" disabled={loggingOut} onClick={() => void handleLogout()}><LogOut size={18} aria-hidden="true" />{loggingOut ? "Çıkış yapılıyor…" : "Çıkış Yap"}</button>
              </div>}
            </div>
          </div>
        </header>

        {tabs.length > 1 && <nav className="cs-subtabs" aria-label="Alt modül sekmeleri">
          {tabs.map((tab) => <Link key={tab.href} href={withOrganizationQuery(tab.href, orgQuery)} className={`cs-subtab ${tab.href === activeHref ? "active" : ""}`} aria-current={tab.href === activeHref ? "page" : undefined}>{tab.label}</Link>)}
        </nav>}

        <div id="main-content" tabIndex={-1} className="cs-content cs-enter">{children}</div>
      </div>
    </div>
  );
}
