import type { Metadata } from "next";
import HakedisWorkspace from "@/components/HakedisWorkspace";
import "./hakedis.css";

export const metadata: Metadata = {
  title: "Hak Ediş ve Yeşil Defter | Teksanor",
  description: "Sözleşme bazlı resmi hak ediş, yeşil defter, metraj, KDV tevkifatı ve kesinti yönetimi.",
};

export default function HakedisPage() {
  return <HakedisWorkspace />;
}
