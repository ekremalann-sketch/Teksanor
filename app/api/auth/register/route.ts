import { NextResponse } from "next/server";
import { accountKindFor } from "@/lib/account-kind";
import { createSession, enforceAuthRateLimit, ensureDefaultAdminAccounts, hashPassword, sessionCookie, RATE_LIMIT_MESSAGE, RateLimitError } from "@/lib/auth";
import { auditStatement, createId, getDb } from "@/lib/db";
import { rejectCrossSiteMutation } from "@/lib/security";

function slugify(value: string) {
  return value.toLocaleLowerCase("tr-TR")
    .replace(/ı/g, "i").replace(/ğ/g, "g").replace(/ü/g, "u").replace(/ş/g, "s").replace(/ö/g, "o").replace(/ç/g, "c")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "calisma-alani";
}

export async function POST(request: Request) {
  const rejected = rejectCrossSiteMutation(request); if (rejected) return rejected;
  try {
    // Önce hız sınırı: kötüye kullanımda veritabanına yazan hazırlık adımları çalışmasın.
    try { await enforceAuthRateLimit(request, "register"); }
    catch { return NextResponse.json({ error: RATE_LIMIT_MESSAGE }, { status: 429, headers: { "Retry-After": "900" } }); }
    await ensureDefaultAdminAccounts();
    const body = (await request.json()) as {
      noticeVersion?:string; accountType?: string; companyName?: string; username?: string; email?: string; fullName?: string; password?: string;
    };
    if(body.noticeVersion!=="2026-10-10")return NextResponse.json({error:"Aydınlatma metnini okuyup doğrulayın."},{status:422});
    const username = body.username?.trim().toLowerCase() ?? "";
    const email = body.email?.trim().toLowerCase() ?? "";
    const fullName = body.fullName?.trim() ?? "";
    // T1: kişisel (hane bütçesi) hesabı yalnız ayrı bayrakla açılır; varsayılan firma hesabıdır.
    const kind = accountKindFor(body.accountType, process.env.HOUSEHOLD_FINANCE_ENABLED);
    const organizationName = kind === "business" ? body.companyName?.trim() ?? "" : `${fullName} · Kişisel Alan`;
    if (!/^[a-z0-9._-]{3,32}$/.test(username)) return NextResponse.json({ error: "Kullanıcı adı 3-32 karakter olmalı; harf, rakam, nokta, tire veya alt çizgi kullanılabilir." }, { status: 400 });
    if (!/^\S+@\S+\.\S+$/.test(email)) return NextResponse.json({ error: "Geçerli bir e-posta adresi girin." }, { status: 400 });
    if (fullName.length < 2 || organizationName.length < 2) return NextResponse.json({ error: "Ad soyad ve firma/çalışma alanı adı gereklidir." }, { status: 400 });
    if (!body.password || body.password.length < 10 || body.password.length > 128) return NextResponse.json({ error: "Yeni hesap parolası en az 10 karakter olmalıdır." }, { status: 400 });

    const database = getDb();
    const userId = createId("user");
    const organizationId = createId("org");
    const slug = `${slugify(organizationName)}-${organizationId.slice(-6).toLowerCase()}`;
    const trialEndsAt = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString();
    const credentials = await hashPassword(body.password);
    await database.batch([
      database.prepare("INSERT INTO users (id, username, email, full_name, password_hash, password_salt, role) VALUES (?, ?, ?, ?, ?, ?, 'user')")
        .bind(userId, username, email, fullName, credentials.hash, credentials.salt),
      database.prepare("INSERT INTO privacy_notice_receipts(user_id,notice_version) VALUES(?,?)").bind(userId,"2026-10-10"),
      database.prepare(`INSERT INTO organizations
        (id, name, slug, kind, plan, subscription_status, trial_ends_at, created_by)
        VALUES (?, ?, ?, ?, 'trial', 'trialing', ?, ?)`)
        .bind(organizationId, organizationName, slug, kind, trialEndsAt, userId),
      database.prepare("INSERT INTO organization_members (organization_id, user_id, role) VALUES (?, ?, 'owner')")
        .bind(organizationId, userId),
      database.prepare("INSERT INTO organization_profiles (organization_id, legal_name, email) VALUES (?, ?, ?)")
        .bind(organizationId, kind === "business" ? organizationName : null, email),
      database.prepare(`INSERT INTO organization_period_summaries
        (id, organization_id, period, sort_order) VALUES (?, ?, 'Başlangıç dönemi', 1)`)
        .bind(createId("summary"), organizationId),
      // Yeni firmada saha ekibi kendi işinde tahsilat girebilir ve parça ayırabilir; yönetici "İş aşamaları" ekranından kapatabilir.
      database.prepare("INSERT INTO service_settings (organization_id, staff_payments, staff_reserve, updated_by) VALUES (?, 1, 1, ?)").bind(organizationId, userId),
      // Denetim kaydı aynı toplu işlemde: kayıt yazılamazsa hesap ve çalışma alanı da oluşmaz.
      auditStatement(userId, "register", "organization", organizationId, `${organizationName} çalışma alanı oluşturuldu.`, organizationId),
    ]);
    const token = await createSession(userId);
    const response = NextResponse.json({
      user: { id: userId, username, fullName, role: "user" },
      organization: { id: organizationId, name: organizationName, kind, subscriptionStatus: "trialing", trialEndsAt },
    }, { status: 201 });
    response.headers.set("Set-Cookie", sessionCookie(token));
    return response;
  } catch (error) {
    if (error instanceof RateLimitError) return NextResponse.json({ error: RATE_LIMIT_MESSAGE }, { status: 429 });
    const message = error instanceof Error && /UNIQUE|constraint/i.test(error.message)
      ? "Bu kullanıcı adı veya e-posta zaten kullanılıyor."
      : "Kayıt oluşturulamadı.";
    return NextResponse.json({ error: message }, { status: 409 });
  }
}
