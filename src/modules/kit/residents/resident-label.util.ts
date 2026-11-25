import type { KitResident } from './resident-lookup';

/** "Unit A1, Lakeview Residences": where a tenant lives. */
export function residentPlace(resident: KitResident): string {
  const unit = resident.unitNo ? `Unit ${resident.unitNo}` : 'no unit on record';
  return resident.propertyName ? `${unit}, ${resident.propertyName}` : unit;
}

/** "Maria Santos, Unit A1, Lakeview Residences": enough to tell two same-name tenants apart. */
export function residentLabel(resident: KitResident): string {
  return `${resident.name}, ${residentPlace(resident)}`;
}

/** One line per tenant, with the id Kit reads their records by. */
export function residentLines(residents: readonly KitResident[]): string {
  return residents.map((resident) => `- ${residentLabel(resident)} (tenant id ${resident.id})`).join('\n');
}
