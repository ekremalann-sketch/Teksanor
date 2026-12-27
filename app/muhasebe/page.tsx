import type { Metadata } from "next";
import MuhasebeClient from "./muhasebe-client";

export const metadata: Metadata = {
  title: "Muhasebe ve Alacak Takibi | Teksanor",
  description: "Onaylı hak ediş alacakları, tahsilat kayıtları, kasa ve servis fatura taslakları.",
};

export default function MuhasebePage() {
  return <MuhasebeClient />;
}
