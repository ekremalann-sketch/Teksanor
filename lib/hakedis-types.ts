import type { ContractKind, HakedisContract, LineKind } from "./hakedis-calc";

export const CONTRACT_TYPES = ["yapim_birim", "yapim_goturu", "karma", "hizmet", "mal", "taseron", "bakim"] as const;
export type ContractType = (typeof CONTRACT_TYPES)[number];

export type TypeInfo = {
  label: string;
  summary: string;
  /** Türün zorunlu ödeme biçimi; boşsa sözleşmede seçilir. */
  kind?: ContractKind;
  line: LineKind;
  units: string[];
  document: string;
  /** Metraj cetvelinin sütun adları: belge no, yer, adet, en, boy, yükseklik. */
  takeoff: { title: string; doc: string; place: string; dims: [string, string, string, string] };
};

const measured: TypeInfo["takeoff"] = { title: "Metraj cetveli", doc: "Ataşman no", place: "Mahal / açıklama", dims: ["Adet", "En", "Boy", "Yükseklik"] };

/** Sözleşme türü yalnız ekran ve belge düzenini belirler; hukuki nitelendirme değildir. */
export const TYPE_INFO: Record<ContractType, TypeInfo> = {
  yapim_birim: { label: "Yapım işi – birim fiyatlı", summary: "Poz, metraj, ataşman ve yeşil defterle ölçülen iş", kind: "birim_fiyat", line: "birim", units: ["m2", "m3", "mt", "adet", "kg", "ton"], document: "YAPIM İŞİ HAK EDİŞ RAPORU", takeoff: measured },
  yapim_goturu: { label: "Yapım işi – götürü / anahtar teslim", summary: "İş gruplarının pursantajına göre ilerleme yüzdesi", kind: "goturu_bedel", line: "goturu", units: ["%"], document: "GÖTÜRÜ BEDEL HAK EDİŞ RAPORU", takeoff: measured },
  karma: { label: "Karma sözleşme", summary: "Götürü bölümler ile birim fiyatlı pozlar bir arada", kind: "karma", line: "birim", units: ["m2", "m3", "mt", "adet", "%"], document: "KARMA SÖZLEŞME HAK EDİŞ RAPORU", takeoff: measured },
  hizmet: { label: "Hizmet alımı", summary: "Aylık bedel, kişi-gün, kişi-ay veya ekipman süresi", line: "birim", units: ["ay", "kişi-gün", "kişi-ay", "ekipman-gün", "ekipman-saat", "saat"], document: "HİZMET ALIMI HAK EDİŞ RAPORU", takeoff: { title: "Puantaj cetveli", doc: "Puantaj no", place: "Görev / birim", dims: ["Kişi / ekipman", "Gün", "Saat", "Katsayı"] } },
  mal: { label: "Mal alımı / teslimat", summary: "İrsaliyeli teslim edilen miktar kadar hak ediş", line: "birim", units: ["adet", "kg", "ton", "set", "paket", "m2", "mt"], document: "MAL TESLİMAT HAK EDİŞ RAPORU", takeoff: { title: "Teslimat cetveli", doc: "İrsaliye no", place: "Teslim yeri / açıklama", dims: ["Teslim adedi", "Birim içerik", "Çarpan 1", "Çarpan 2"] } },
  taseron: { label: "Taşeron (alt yüklenici)", summary: "Alt yükleniciye ödenen veya ana yükleniciden alınan hak ediş", line: "birim", units: ["m2", "m3", "mt", "adet", "kg", "kişi-gün"], document: "ALT YÜKLENİCİ HAK EDİŞ RAPORU", takeoff: measured },
  bakim: { label: "Bakım / servis sözleşmesi", summary: "Aylık veya dönemsel sabit bedel, ek işler", line: "birim", units: ["ay", "adet", "sefer", "saat"], document: "BAKIM SÖZLEŞMESİ HAK EDİŞ RAPORU", takeoff: { title: "Servis kayıtları", doc: "Servis formu no", place: "Ziyaret / açıklama", dims: ["Adet", "Saat", "Çarpan 1", "Çarpan 2"] } },
};

export function contractTypeOf(contract: Pick<HakedisContract, "contract_type" | "contract_kind">): ContractType {
  const saved = CONTRACT_TYPES.find((type) => type === contract.contract_type);
  return saved ?? (contract.contract_kind === "goturu_bedel" ? "yapim_goturu" : contract.contract_kind === "karma" ? "karma" : "yapim_birim");
}
export const typeInfo = (contract: Pick<HakedisContract, "contract_type" | "contract_kind">) => TYPE_INFO[contractTypeOf(contract)];
export const isPayer = (contract: Pick<HakedisContract, "party_role">) => contract.party_role === "odeyen";
/** Karşı taraf: ödeyen isek alt yüklenici/tedarikçi, alacaklı isek işveren. */
export const counterparty = (contract: Pick<HakedisContract, "party_role" | "employer_name" | "contractor_name">) => (isPayer(contract) ? contract.contractor_name || "" : contract.employer_name);

/** Poz numarası karşılaştırma anahtarı: büyük/küçük harf ve boşluk farkı yeni poz açmaz. */
export const pozKey = (value: string) => value.replace(/\s+/g, "").toLocaleUpperCase("tr-TR");
