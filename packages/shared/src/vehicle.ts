import { normalizeIndianDigits } from './india';

/** Full transient registration only. A stored suffix is never a vehicle identity. */
export function normalizeVehicleRegistration(value: string | null | undefined): string | null {
  if (!value) return null;
  const compact = normalizeIndianDigits(value).replace(/[\s\p{Pd}]/gu, '').toUpperCase();
  return /^(?:[A-Z]{2}\d{1,2}[A-Z]{1,3}\d{1,4}|\d{2}BH\d{4}[A-Z]{1,2})$/u.test(compact) ? compact : null;
}

/** The server supplies scoped HMACs for persisted records; never match last four alone. */
export function vehicleMatchIdentity(fields: { vehicle_reg: string | null; vehicle_match_key?: string | null }): string | null {
  if (fields.vehicle_match_key && /^[a-f0-9]{64}$/u.test(fields.vehicle_match_key)) return `key:${fields.vehicle_match_key}`;
  const full = normalizeVehicleRegistration(fields.vehicle_reg);
  return full ? `transient:${full}` : null;
}

/** Suitable for display and storage, never for equality or deduplication. */
export function vehicleDisplayLast4(value: string | null | undefined): string | null {
  if (!value) return null;
  const compact = normalizeIndianDigits(value).replace(/[^a-z0-9]/giu, '').toUpperCase();
  return compact ? compact.slice(-4) : null;
}
