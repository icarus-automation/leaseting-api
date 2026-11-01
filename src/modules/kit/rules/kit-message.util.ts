export interface RentOverdueFacts {
  residentName: string;
  unitNo: string;
  daysOverdue: number;
  outstanding: number;
}

export interface LeaseExpiringFacts {
  residentName: string;
  unitNo: string;
  daysLeft: number;
  endDate: Date;
}

export interface UnitVacantFacts {
  unitNo: string;
  propertyName: string;
  daysVacant: number;
}

const RENT_OVERDUE_TEMPLATES: readonly ((facts: RentOverdueFacts) => string)[] = [
  (f) =>
    `Unit ${f.unitNo} rent is ${dayCount(f.daysOverdue)} overdue, ${money(f.outstanding)} outstanding from ${f.residentName}.`,
  (f) =>
    `${f.residentName} (Unit ${f.unitNo}) is ${dayCount(f.daysOverdue)} past due on rent, ${money(f.outstanding)} outstanding.`,
  (f) =>
    `${money(f.outstanding)} rent for Unit ${f.unitNo} has been outstanding ${dayCount(f.daysOverdue)}. Tenant: ${f.residentName}.`,
  (f) =>
    `Rent for Unit ${f.unitNo} hasn't come in. ${dayCount(f.daysOverdue)} late, ${money(f.outstanding)} from ${f.residentName}.`,
];

const LEASE_EXPIRING_TEMPLATES: readonly ((facts: LeaseExpiringFacts) => string)[] = [
  (f) => `${f.residentName}'s lease on Unit ${f.unitNo} ends ${relativeDay(f.daysLeft)} (${longDate(f.endDate)}).`,
  (f) => `Unit ${f.unitNo}: ${f.residentName}'s lease expires ${longDate(f.endDate)}, ${relativeDay(f.daysLeft)}.`,
  (f) => `Renewal window open: Unit ${f.unitNo} (${f.residentName}) runs out ${longDate(f.endDate)}.`,
  (f) => `${f.residentName} on Unit ${f.unitNo} is up for renewal. The lease ends ${relativeDay(f.daysLeft)}.`,
];

const UNIT_VACANT_TEMPLATES: readonly ((facts: UnitVacantFacts) => string)[] = [
  (f) => `Unit ${f.unitNo} at ${f.propertyName} has been vacant ${dayCount(f.daysVacant)}.`,
  (f) => `${f.propertyName} Unit ${f.unitNo}: ${dayCount(f.daysVacant)} with no tenant.`,
  (f) => `No lease on Unit ${f.unitNo} (${f.propertyName}) for ${dayCount(f.daysVacant)} now.`,
  (f) => `Unit ${f.unitNo} at ${f.propertyName} is still empty after ${dayCount(f.daysVacant)}.`,
];

export function rentOverdueMessage(facts: RentOverdueFacts, dedupeKey: string): string {
  return pick(RENT_OVERDUE_TEMPLATES, dedupeKey)(facts);
}

export function leaseExpiringMessage(facts: LeaseExpiringFacts, dedupeKey: string): string {
  return pick(LEASE_EXPIRING_TEMPLATES, dedupeKey)(facts);
}

export function unitVacantMessage(facts: UnitVacantFacts, dedupeKey: string): string {
  return pick(UNIT_VACANT_TEMPLATES, dedupeKey)(facts);
}

function pick<T>(templates: readonly T[], seed: string): T {
  let hash = 0;
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) | 0;
  }
  return templates[Math.abs(hash) % templates.length];
}

function dayCount(days: number): string {
  return `${days} day${days === 1 ? '' : 's'}`;
}

function relativeDay(days: number): string {
  if (days <= 0) return 'today';
  if (days === 1) return 'tomorrow';
  return `in ${dayCount(days)}`;
}

function money(value: number): string {
  return `₱${value.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function longDate(date: Date): string {
  return date.toLocaleDateString('en-PH', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}
