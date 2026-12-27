import type { getDb } from "./db";
import { todayTr } from "./format-tr";
type Db = ReturnType<typeof getDb>;

/** İş numarasının yılı Türkiye takvimine göredir. */
export const orderYear = () => todayTr().slice(0, 4);

/**
 * Sıradaki iş numarasını ayırır (İŞ-2026-0001). İş kaydıyla aynı toplu işlemde çalışır; iki eşzamanlı istek aynı sırayı alamaz.
 * İlk kullanımda sayaç, firmada o yıl için daha önce verilmiş en büyük numaradan devam eder.
 */
export function nextNumberStatement(db: Db, organizationId: string, year: string, when: { sql: string; values: unknown[] } = { sql: "1=1", values: [] }) {
  const prefix = `İŞ-${year}-`;
  return db.prepare(`INSERT INTO service_counters (organization_id, year, last_value)
    SELECT ?, ?, 1 + COALESCE((SELECT MAX(CAST(substr(order_number, ?) AS INTEGER)) FROM work_orders WHERE organization_id = ? AND order_number LIKE ?), 0)
    WHERE ${when.sql}
    ON CONFLICT (organization_id, year) DO UPDATE SET last_value = last_value + 1`)
    .bind(organizationId, year, prefix.length + 1, organizationId, `${prefix}%`, ...when.values);
}

/** Sayacın son değerinden numara üreten SQL ifadesi. Bağlanacak değerler: yıl, firma, yıl. */
export const ORDER_NUMBER_SQL = "(SELECT 'İŞ-' || ? || '-' || printf('%04d', last_value) FROM service_counters WHERE organization_id = ? AND year = ?)";
