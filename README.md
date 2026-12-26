# TEKSANOR

**Teknik Servis, Saha Operasyonları ve Resmi Hak Ediş Platformu**  
*Field Service Operations, Multi-Tenant Workspace & Construction Progress Payment (Hak Ediş) Platform* · [English Documentation](README.en.md)

Teksanor, teknik servis, bakım-onarım ve mühendislik-taahhüt firmalarının saha işlerini, müşteri onaylarını, stok/kasa akışını ve dönemsel hak ediş süreçlerini tek bir kurumsal çalışma alanında yönetmesi için geliştirilmiştir.

Her firma kendi kurumsal profili, logosu ve yetki matrisiyle izole biçimde çalışır; veriler firma bazında (`organization_id`) kesin olarak ayrılır.

---

## Temel Modüller

- **Resmi Hak Ediş ve Yeşil Defter (`/hakedis`):** Sözleşme ve birim fiyat/keşif pozları, önceki onaylı dönemden otomatik devirli kümülatif metraj (kuruş ve milli-birim tam sayı hesabı), yapılandırılabilir KDV ve KDV tevkifatı, teminat/avans/ceza kesintileri, görevler ayrılığına bağlı onay akışı, firma logolu 5 sekmeli resmi Excel (`.xlsx`) ve A4 resmi PDF çıktısı.
- **Kurumsal Firma Profili ve Logo Yönetimi:** PNG/JPEG/WebP magic-byte doğrulamalı firma logosu yükleme, IBAN doğrulama, imza yetkilisi ve antet bilgilerinin tüm çıktılara otomatik yansıtılması.
- **Servis Masası ve Saha Planlama (`/servis`, `/servis/plan`):** İş emri, teklif revizyonu, süreli müşteri onay bağlantısı, dijital imza, kontrol listesi şablonları, parça/stok hareketi, günlük kasa ve QR ekipman geçmişi.
- **Departman İş Akışları ve Operasyon Paneli (`/panel`, `/birimler`):** Proje, görev, bakım planı, satın alma, müşteri ilişkileri, finans/gider takibi ve Excel içe/dışa aktarma.

---

## Güvenlik ve Mimari

- **Çok kiracılı izolasyon:** Tüm veritabanı sorguları ve API uç noktaları `organization_id` ve rol matrisiyle korunur.
- **Kimlik ve oturum:** Çok faktörlü doğrulama (MFA), oturum zaman aşımı, CSRF/köken denetimi ve atomik denetim günlüğü (`audit_logs`).
- **Dosya ve çıktı güvenliği:** Logo yüklemelerinde SVG/HTML kesin reddedilir; Excel/CSV dışa aktarımlarında formül enjeksiyonu etkisizleştirilir.
- **Teknoloji:** React 19, TypeScript, Vinext, Tailwind CSS, Cloudflare Pages / Workers, D1, R2, ExcelJS.

---

## Yerel Kurulum ve Doğrulama

```bash
npm ci --ignore-scripts
npm run ci
```

## English Summary

**Teksanor** is a multi-tenant operations and **progress payment (Hak Ediş)** platform built for field service, maintenance, and engineering/contracting companies. It unifies work orders, dispatch scheduling, customer approvals, inventory, cash register, company branding/logo management, and official multi-period progress billing (BOQ, cumulative measurement book / Yeşil Defter, configurable VAT & withholding tax, retention/advance deductions, separation-of-duties approval, 5-sheet branded Excel `.xlsx`, and official A4 PDF output). See [README.en.md](README.en.md) for the full English documentation.
