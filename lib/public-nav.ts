// Tanıtım sayfalarının tek üst menüsü: ana sayfa, kurumsal sayfalar ve içerik sayfaları aynı bağlantıları aynı sırayla gösterir.
export const PUBLIC_NAV = [
  { href: "/platform", label: "Platform" },
  { href: "/sektorler", label: "Sektörler" },
  { href: "/fiyatlandirma", label: "Paketler" },
  { href: "/guven", label: "Güven" },
  { href: "/hakkimizda", label: "Hakkımızda" },
] as const;
