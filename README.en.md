# TEKSANOR

**Field Service Operations & Official Progress Payment (Hak Ediş) Platform**  
[Türkçe Dokümantasyon](README.md)

Teksanor brings field service, maintenance operations, project tracking, and official construction/contracting progress billing together in a single multi-tenant workspace.

Every company operates inside a strictly isolated tenant boundary (`organization_id`) with its own branding, role permissions, approval rules, and immutable audit trail.

---

## Core Modules

- **Progress Payments & Measurement Book (`/hakedis`):** Contract & Bill of Quantities (BOQ) management, automatic multi-period carryover (Yeşil Defter) using integer-cent and milli-unit arithmetic, configurable VAT and withholding VAT (KDV Tevkifatı), retention/advance/penalty deductions, separation-of-duties approval (preparer cannot approve), locked approved periods, 5-sheet branded Excel (`.xlsx`) exports, and official A4 print/PDF reports.
- **Corporate Branding & Logo Upload (`/api/organization/logo`):** Magic-byte validated PNG/JPEG/WebP logo upload (SVG/HTML blocked), IBAN MOD-97 validation, brand color, and authorized signatory blocks embedded directly into official outputs.
- **Service Desk & Field Dispatch (`/servis`, `/servis/plan`):** Work orders, versioned quotes, expiring customer approval links, signature capture, checklist templates, parts inventory, daily cash register, and QR equipment history.
- **Operations Portal (`/panel`, `/birimler`):** Projects, maintenance plans, procurement, CRM, treasury/expense tracking, and structured Excel import/export.

## Security & Stack

- **Stack:** React 19, TypeScript, Vinext, Tailwind CSS, Cloudflare Pages / Workers, D1, R2, ExcelJS.
- **Security:** Tenant-scoped parameterized queries, RBAC matrix, MFA, CSRF/origin guards, formula-injection sanitization on spreadsheets, and atomic `audit_logs`.

## Local Verification

```bash
npm ci --ignore-scripts
npm run ci
```
