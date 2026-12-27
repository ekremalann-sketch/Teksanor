"use client";
import { useState } from "react";
import { accessRules, type AccessProfile } from "@/lib/access-rules";
import { DEPARTMENTS } from "@/lib/department-catalog";
import Field from "./Field";

const HELP: Record<Exclude<AccessProfile, "owner">, string> = {
  employee: "Yalnız kendisine atanan servis işlerini ve görevleri görür. Birimi satın alma veya depo ise stok ekranını da kullanır.",
  manager: "İşleri, teklifleri, planlamayı, stok ve kasayı yönetir. Hak ediş, muhasebe ve kullanıcı yönetimi kapalıdır.",
  finance: "Muhasebe, hak ediş, tahsilat ve raporları kullanır. Servis işlerini değiştiremez.",
  hr: "Çalışan kayıtlarını ve insan kaynakları süreçlerini yönetir. Servis ve finans ekranları kapalıdır.",
  it: "Operasyon, ekipman, belge ve otomasyon ekranlarını kullanır. Finans ve ücret bilgisi göremez.",
  ceo: "Bütün operasyon ve finans ekranlarını görür, hak ediş onaylayabilir. Kullanıcı yetkilerini değiştiremez.",
  company_admin: "Firmadaki bütün ekranları ve kullanıcı yetkilerini yönetir.",
};

/** Yeni kullanıcı alanları. Açıklama, seçilen erişim profiline göre değişir. */
export function UserFields() {
  const [profile, setProfile] = useState<Exclude<AccessProfile, "owner">>("employee");
  return <div className="form-grid">
    <Field label="Ad soyad" required><input name="fullName" autoComplete="off" required /></Field>
    <Field label="Kullanıcı adı" required><input name="username" pattern="[a-zA-Z0-9._\-]{3,32}" title="3-32 karakter: harf, rakam, nokta, tire" autoComplete="off" required /></Field>
    <Field label="Geçici parola (en az 10 karakter)" required><input name="password" type="password" autoComplete="new-password" minLength={10} maxLength={128} required /></Field>
    <label><span>Erişim profili</span><select name="accessProfile" value={profile} onChange={(event) => setProfile(event.target.value as typeof profile)}>
      {(Object.keys(HELP) as (keyof typeof HELP)[]).map((key) => <option key={key} value={key}>{accessRules[key].label}</option>)}
    </select></label>
    <label><span>Birim</span><select name="department"><option value="">Belirtilmedi</option>{DEPARTMENTS.map((department) => <option key={department.name}>{department.name}</option>)}</select></label>
    <label><span>Görev unvanı</span><input name="jobRole" /></label>
    <input type="hidden" name="role" value="user" />
    <p className="full form-help">{HELP[profile]} Geçici parolayı güvenli bir kanaldan iletin; kişi ilk girişte Hesap Güvenliği ekranından değiştirsin.</p>
  </div>;
}
