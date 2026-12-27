import { getDb } from "./db";

export type ServiceSettings = { staffPayments: boolean; staffReserve: boolean };

/** Saha ekibinin kendi işindeki ek yetkileri (tahsilat girme, depodan parça ayırma). Firma ayarı yoksa kapalıdır. */
export async function serviceSettings(organizationId: string): Promise<ServiceSettings> {
  const row = await getDb().prepare("SELECT staff_payments, staff_reserve FROM service_settings WHERE organization_id = ?").bind(organizationId).first<{ staff_payments: number; staff_reserve: number }>();
  return { staffPayments: Boolean(row?.staff_payments), staffReserve: Boolean(row?.staff_reserve) };
}
