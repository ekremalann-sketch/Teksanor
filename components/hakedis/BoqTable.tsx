"use client";
import { useState, type FormEvent } from "react";
import { ALLOWED_UNITS, formatCents, formatMilli, type HakedisBoqItem } from "@/lib/hakedis-calc";
import { centsToInput, moneyToCents } from "@/lib/money-input";

type Props = { items: HakedisBoqItem[]; currency: string; canEdit: boolean; busy: boolean; onAction: (body: Record<string, unknown>, done: string) => Promise<boolean> };

/** Keşif pozları. Onaydaki veya onaylı dönemde kullanılan pozu sunucu değiştirmez; nedeni kullanıcıya yazılır. */
export function BoqTable({ items, currency, canEdit, busy, onAction }: Props) {
  const [editing, setEditing] = useState<string | null>(null), [error, setError] = useState("");
  async function save(event: FormEvent<HTMLFormElement>, item: HakedisBoqItem) {
    event.preventDefault();
    const f = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    const price = moneyToCents(f.unitPrice), qty = Number(f.contractQty);
    if (price === null || !Number.isFinite(qty) || qty < 0) { setError("Miktar ve birim fiyatı kontrol edin (ör. 1.250,50)."); return; }
    setError("");
    if (await onAction({ action: "update_boq_item", id: item.id, pozNo: f.pozNo, description: f.description, unit: f.unit, contractQtyMilli: Math.round(qty * 1000), unitPriceCents: price }, `${f.pozNo} pozu güncellendi.`)) setEditing(null);
  }
  function remove(item: HakedisBoqItem) {
    if (window.confirm(`${item.poz_no} · ${item.description} pozu silinsin mi? Taslak dönemlerdeki metrajı da silinir.`)) void onAction({ action: "delete_boq_item", id: item.id }, `${item.poz_no} pozu silindi.`);
  }
  if (!items.length) return <p className="hk-muted">Henüz poz eklenmedi.</p>;
  return <div className="hk-table-wrap" role="region" aria-label="Tablo" tabIndex={0}>
    {error && <p role="alert" className="hk-hint uyari">{error}</p>}
    <table className="hk-table">
      <thead><tr><th>Poz No</th><th>İş Kalemi</th><th>Birim</th><th className="num">Sözleşme Miktarı</th><th className="num">Birim Fiyat</th><th className="num">Sözleşme Tutarı</th>{canEdit && <th><span className="sr-only">İşlem</span></th>}</tr></thead>
      <tbody>
        {items.map((b) => editing === b.id
          ? <tr key={b.id}><td colSpan={7}>
              <form className="hk-form-grid" onSubmit={(event) => void save(event, b)}>
                <label className="hk-field"><span>Poz No</span><input name="pozNo" required defaultValue={b.poz_no} /></label>
                <label className="hk-field"><span>İş kalemi</span><input name="description" required defaultValue={b.description} /></label>
                <label className="hk-field"><span>Birim</span><select name="unit" defaultValue={b.unit}>{ALLOWED_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}</select></label>
                <label className="hk-field"><span>Sözleşme miktarı</span><input name="contractQty" type="number" min="0" step="0.001" required defaultValue={b.contract_qty_milli / 1000} /></label>
                <label className="hk-field"><span>Birim fiyat ({currency})</span><input name="unitPrice" inputMode="decimal" required defaultValue={centsToInput(b.unit_price_cents)} /></label>
                <div className="hk-field hk-row-actions"><button className="hk-btn hk-btn-primary" disabled={busy}>Pozu kaydet</button><button type="button" className="hk-btn" onClick={() => setEditing(null)}>Vazgeç</button></div>
              </form>
            </td></tr>
          : <tr key={b.id}>
              <td><strong>{b.poz_no}</strong></td><td>{b.description}</td><td>{b.unit}</td>
              <td className="num">{formatMilli(b.contract_qty_milli)}</td><td className="num">{formatCents(b.unit_price_cents, currency)}</td>
              <td className="num">{formatCents(Math.round((b.contract_qty_milli * b.unit_price_cents) / 1000), currency)}</td>
              {canEdit && <td><div className="hk-row-actions"><button type="button" className="hk-btn" aria-label={`${b.poz_no} pozunu düzenle`} disabled={busy} onClick={() => setEditing(b.id)}>Düzenle</button><button type="button" className="hk-btn hk-btn-danger" aria-label={`${b.poz_no} pozunu sil`} disabled={busy} onClick={() => remove(b)}>Sil</button></div></td>}
            </tr>)}
        <tr className="total-row"><td colSpan={5}>POZLARIN SÖZLEŞME TOPLAMI</td><td className="num">{formatCents(items.reduce((sum, b) => sum + Math.round((b.contract_qty_milli * b.unit_price_cents) / 1000), 0), currency)}</td>{canEdit && <td />}</tr>
      </tbody>
    </table>
  </div>;
}
