import {NextResponse} from "next/server";
import {getCurrentUser} from "@/lib/auth";
import {getMemberAccess} from "@/lib/access";
import {getDb} from "@/lib/db";
import {recordRead} from "@/lib/read-audit";
import {ensureServiceColumns,serviceJob} from "@/lib/service";
import {quoteSnapshot} from "@/lib/service-quotes";
import {requireOrganization} from "@/lib/tenancy";

// Servis formunun antet bilgisi ve müşteriye zaten gösterilen teklif kalemleri. İç maliyet ve banka bilgisi dönmez.
export async function GET(request:Request){
 const fail=(error:string,status:number)=>NextResponse.json({error},{status});
 const user=await getCurrentUser(request);if(!user)return fail("Oturum gerekli.",401);
 let organization;try{({organization}=await requireOrganization(request,user));}catch{return fail("Erişim reddedildi.",403);}
 await ensureServiceColumns();
 const access=await getMemberAccess(user,organization);const manage=["owner","company_admin","ceo","manager"].includes(access.profile);
 const job=await serviceJob(String(new URL(request.url).searchParams.get("id")||"").slice(0,100),organization.id);
 if(!job||(!manage&&job.assigned_user_id!==user.id))return fail("Servis kaydı bulunamadı.",404);
 const p=await getDb().prepare("SELECT legal_name,address,phone,email,tax_office,tax_number,logo_data_url FROM organization_profiles WHERE organization_id=?").bind(organization.id).first<Record<string,string|null>>();
 const snapshot=await quoteSnapshot(getDb(),organization.id,job.id,job.version);
 await recordRead(user.id,organization.id,"service-form");
 return NextResponse.json({company:{name:p?.legal_name||organization.name,logo:p?.logo_data_url??null,address:p?.address??null,phone:p?.phone??null,email:p?.email??null,taxOffice:p?.tax_office??null,taxNumber:p?.tax_number??null},
  lines:snapshot?(JSON.parse(snapshot.lines) as {label:string;quantity:number;unitCents:number}[]).map(({label,quantity,unitCents})=>({label,quantity,unitCents})):[],vatMode:snapshot?.vat_mode??null},{headers:{"Cache-Control":"private, no-store"}});
}
