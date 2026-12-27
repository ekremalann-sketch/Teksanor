import {homeFor as roleHome,type AccessProfile} from "./access-rules";
import {isStockKeeper} from "./service-staff";
/** Kişinin girişte ve "Ana sayfa" bağlantısında açtığı ekran. */
export function homeFor(access:{profile:string;department?:string|null;jobRole?:string}){
 if(access.profile==="finance")return "/muhasebe";
 if(access.profile==="employee")return isStockKeeper(access)?"/servis/stok":"/servis?view=today";
 const home=roleHome(access.profile as AccessProfile,access.department);
 return home.startsWith("#")?"/panel"+home:home;
}
