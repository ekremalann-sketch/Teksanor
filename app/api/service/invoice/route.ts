import {NextResponse} from "next/server";
import {getCurrentUser} from "@/lib/auth";
import {requireOrganization} from "@/lib/tenancy";
import {getMemberAccess} from "@/lib/access";
import {ensureServiceColumns} from "@/lib/service";
import {serviceInvoiceDraft} from "@/lib/service-invoice";

// Muhasebe XML ön taslağı indirme (standart uyumu doğrulanmadı). Servis masasında yalnız yönetici indirir;
// finans ekibi aynı taslağı Muhasebe ekranından (/api/receivables/invoice) alır.
export async function GET(request:Request){
 const user=await getCurrentUser(request);if(!user)return NextResponse.json({error:"Oturum gerekli."},{status:401});
 let organization;
 try{({organization}=await requireOrganization(request,user));}catch{return NextResponse.json({error:"Erişim reddedildi."},{status:403});}
 await ensureServiceColumns();
 const access=await getMemberAccess(user,organization);
 if(!["owner","company_admin","ceo","manager"].includes(access.profile))return NextResponse.json({error:"Fatura taslağını yönetici indirir."},{status:403});
 return serviceInvoiceDraft(request,organization,user.id);
}
