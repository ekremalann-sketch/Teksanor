"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import {
  Building2,
  CalendarRange,
  ClipboardCheck,
  FileSpreadsheet,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  Package,
  ShieldCheck,
  Users,
  Wallet,
  Workflow,
  Wrench,
  X,
  type LucideIcon,
} from "lucide-react";
import { signOut } from "@/lib/org-client";

export type CorporateShellTab = {
  href: string;
  label: string;
};

export type CorporateShellProps = {
  activeHref: string;
  title: string;
  moduleBadge?: string;
  organizationName?: string | null;
  subTabs?: CorporateShellTab[];
  topbarActions?: ReactNode;
  children: ReactNode;
};

type NavItem = {
  href: string;
  label: string;
  icon: LucideIcon;
};

type NavGroup = {
  label: string;
  items: NavItem[];
};

const NAV_GROUPS: NavGroup[] = [
  {
    label: "Ana Çalışma Alanı",
    items: [
      { href: "/panel", label: "Şirket Paneli", icon: LayoutDashboard },
      { href: "/servis", label: "Servis Masası", icon: Wrench },
      { href: "/hakedis", label: "Hak Ediş & Yeşil Defter", icon: FileSpreadsheet },
      { href: "/birimler", label: "Departman Akışları", icon: Building2 },
    ],
  },
  {
    label: "Servis Alt Modülleri",
    items: [
      { href: "/servis/plan", label: "Planlama", icon: CalendarRange },
      { href: "/servis/stok", label: "Stok & Parça", icon: Package },
      { href: "/servis/kasa", label: "Günlük Kasa", icon: Wallet },
      { href: "/servis/sablonlar", label: "Şablonlar", icon: ClipboardCheck },
      { href: "/servis/akis", label: "Akış Editörü", icon: Workflow },
    ],
  },
  {
    label: "Yönetim & Uyum",
    items: [
      { href: "/kullanicilar", label: "Kullanıcılar & Yetki", icon: Users },
      { href: "/veri-yonetimi", label: "Veri Yönetimi / KVKK", icon: ShieldCheck },
      { href: "/hesap-guvenligi", label: "Hesap Güvenliği", icon: KeyRound },
    ],
  },
];

export const SERVIS_SUB_TABS: CorporateShellTab[] = [
  { href: "/servis", label: "İşler" },
  { href: "/servis/plan", label: "Planlama" },
  { href: "/servis/stok", label: "Stok & Parça" },
  { href: "/servis/kasa", label: "Günlük Kasa" },
  { href: "/servis/sablonlar", label: "Şablonlar" },
  { href: "/servis/akis", label: "Akış Editörü" },
];

const ALL_ITEMS = NAV_GROUPS.flatMap((group) => group.items);

function withOrganizationQuery(href: string, organizationId: string): string {
  if (!organizationId) return href;
  const sep = href.includes("?") ? "&" : "?";
  return `${href}${sep}organizationId=${encodeURIComponent(organizationId)}`;
}

export default function CorporateShell({
  activeHref,
  title,
  moduleBadge,
  organizationName,
  subTabs,
  topbarActions,
  children,
}: CorporateShellProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [orgQuery, setOrgQuery] = useState("");
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    try {
      const id = new URLSearchParams(window.location.search).get("organizationId") || "";
      if (id) setOrgQuery(id);
    } catch {
      // Tarayıcı ortamı dışında sessizce atla.
    }
  }, []);

  useEffect(() => {
    if (!drawerOpen) return;
    const previousOverflow = document.body.style.overflow;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDrawerOpen(false);
    };
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [drawerOpen]);

  const activeGroup = NAV_GROUPS.find((group) => group.items.some((item) => item.href === activeHref));
  const badgeLabel = moduleBadge || activeGroup?.label || "Çalışma Alanı";
  const currentSelectValue = ALL_ITEMS.some((item) => item.href === activeHref) ? activeHref : "/panel";

  function handleQuickSwitch(nextHref: string) {
    const matched = ALL_ITEMS.find((item) => item.href === nextHref);
    if (!matched || matched.href === activeHref) return;
    window.location.assign(withOrganizationQuery(matched.href, orgQuery));
  }

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    await signOut("/giris");
  }

  return (
    <div className="cs-shell">
      <aside className={`cs-sidebar ${drawerOpen ? "open" : ""}`} aria-label="Kurumsal modül menüsü">
        <div className="cs-brand">
          <Link className="cs-brand-link" href={withOrganizationQuery("/panel", orgQuery)} aria-label="Teksanor Şirket Paneli">
            <img src="/assets/teksanor-logo.webp" alt="Teksanor" decoding="async" />
          </Link>
          <button type="button" className="cs-close-btn" onClick={() => setDrawerOpen(false)} aria-label="Menüyü kapat">
            <X size={18} />
          </button>
        </div>

        {organizationName && (
          <div className="cs-org-pill">
            <small>Aktif Kurum</small>
            <strong title={organizationName}>{organizationName}</strong>
          </div>
        )}

        <nav className="cs-nav" aria-label="Çalışma alanı modülleri">
          {NAV_GROUPS.map((group) => (
            <div key={group.label} className="cs-nav-group">
              <span className="cs-nav-label">{group.label}</span>
              {group.items.map((item) => {
                const Icon = item.icon;
                const isActive = item.href === activeHref;
                return (
                  <Link
                    key={item.href}
                    href={withOrganizationQuery(item.href, orgQuery)}
                    className={`cs-nav-link ${isActive ? "active" : ""}`}
                    aria-current={isActive ? "page" : undefined}
                    onClick={() => setDrawerOpen(false)}
                  >
                    <Icon size={17} aria-hidden="true" />
                    <span>{item.label}</span>
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="cs-sidebar-foot">
          <div className="cs-sidebar-status">
            <ShieldCheck size={16} aria-hidden="true" />
            <span>Kurumsal Oturum Korumalı</span>
          </div>
          <button
            type="button"
            className="cs-sidebar-logout"
            disabled={loggingOut}
            onClick={() => void handleLogout()}
          >
            <LogOut size={16} aria-hidden="true" />
            <span>{loggingOut ? "Çıkış yapılıyor..." : "Çıkış Yap"}</span>
          </button>
        </div>
      </aside>

      {drawerOpen && (
        <button
          type="button"
          className="cs-backdrop"
          onClick={() => setDrawerOpen(false)}
          aria-label="Menüyü kapat"
        />
      )}

      <div className="cs-main">
        <header className="cs-topbar">
          <div className="cs-topbar-left">
            <button
              type="button"
              className="cs-menu-btn"
              onClick={() => setDrawerOpen(true)}
              aria-label="Modül menüsünü aç"
              aria-expanded={drawerOpen}
            >
              <Menu size={20} />
            </button>
            <nav className="cs-breadcrumb" aria-label="Konum yolu">
              <Link href={withOrganizationQuery("/panel", orgQuery)}>Teksanor</Link>
              <span className="cs-breadcrumb-sep" aria-hidden="true">/</span>
              <span className="cs-breadcrumb-current">{title}</span>
            </nav>
            <span className="cs-module-badge">{badgeLabel}</span>
          </div>

          <div className="cs-topbar-right">
            {topbarActions}
            <label className="cs-switcher">
              <span className="sr-only">Modül değiştir</span>
              <select
                aria-label="Hızlı modül geçişi"
                value={currentSelectValue}
                onChange={(event) => handleQuickSwitch(event.target.value)}
              >
                {NAV_GROUPS.map((group) => (
                  <optgroup key={group.label} label={group.label}>
                    {group.items.map((item) => (
                      <option key={item.href} value={item.href}>
                        {item.label}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>
            <Link
              href={withOrganizationQuery("/hesap-guvenligi", orgQuery)}
              className="cs-topbar-link"
              aria-label="Hesap Güvenliği"
              title="Hesap Güvenliği"
            >
              <KeyRound size={16} aria-hidden="true" />
              <span>Hesap Güvenliği</span>
            </Link>
            <button
              type="button"
              className="cs-logout-btn"
              disabled={loggingOut}
              onClick={() => void handleLogout()}
              aria-label="Çıkış Yap"
              title="Çıkış Yap"
            >
              <LogOut size={16} aria-hidden="true" />
              <span>{loggingOut ? "Çıkış..." : "Çıkış Yap"}</span>
            </button>
          </div>
        </header>

        {subTabs && subTabs.length > 0 && (
          <nav className="cs-subtabs" aria-label="Alt modül sekmeleri">
            {subTabs.map((tab) => {
              const isActive = tab.href === activeHref;
              return (
                <Link
                  key={tab.href}
                  href={withOrganizationQuery(tab.href, orgQuery)}
                  className={`cs-subtab ${isActive ? "active" : ""}`}
                  aria-current={isActive ? "page" : undefined}
                >
                  {tab.label}
                </Link>
              );
            })}
          </nav>
        )}

        <div id="main-content" tabIndex={-1} className="cs-content cs-enter">
          {children}
        </div>
      </div>
    </div>
  );
}
