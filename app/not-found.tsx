import { SearchX } from "lucide-react";
import { NotFoundLinks } from "@/components/NotFoundLinks";

export default function NotFound() {
  return <main id="main-content" tabIndex={-1} className="app-error-page"><section><img src="/assets/teksanor-logo.webp" alt="Teksanor" /><div className="app-error-icon"><SearchX aria-hidden="true" /></div><span>SAYFA BULUNAMADI</span><h1>Aradığınız sayfa taşınmış veya kaldırılmış olabilir.</h1><NotFoundLinks /></section></main>;
}
