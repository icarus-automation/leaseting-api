/**
 * Kit's factual line. Templated on purpose: every figure a property manager
 * acts on has to be reproducible and testable, so no LLM ever produces one.
 * DeepSeek only adds KitEvent.flavor as commentary on top of this string.
 *
 * Variety comes from several phrasings per rule, chosen by hashing the event's
 * dedupeKey — stable for a given issue (a re-run never rewrites history) but
 * varied across a list, without an API call.
 */

export interface RentOverdueFacts {
  tenantName: string;
  unitNo: string;
  daysOverdue: number;
  /** Bill amount less recorded payments — partial payments are common. */
  outstanding: number;
}

export interface LeaseExpiringFacts {
  tenantName: string;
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
    `Unit ${f.unitNo} rent is ${dayCount(f.daysOverdue)} overdue — ${money(f.outstanding)} outstanding from ${f.tenantName}.`,
  (f) =>
    `${f.tenantName} (Unit ${f.unitNo}) is ${dayCount(f.daysOverdue)} past due on rent, ${money(f.outstanding)} outstanding.`,
  (f) =>
    `${money(f.outstanding)} rent for Unit ${f.unitNo} has been outstanding ${dayCount(f.daysOverdue)}. Tenant: ${f.tenantName}.`,
  (f) =>
    `Rent for Unit ${f.unitNo} hasn't come in — ${dayCount(f.daysOverdue)} late, ${money(f.outstanding)} from ${f.tenantName}.`,
];

const LEASE_EXPIRING_TEMPLATES: readonly ((facts: LeaseExpiringFacts) => string)[] = [
  (f) => `${f.tenantName}'s lease on Unit ${f.unitNo} ends ${relativeDay(f.daysLeft)} (${longDate(f.endDate)}).`,
  (f) => `Unit ${f.unitNo} — ${f.tenantName}'s lease expires ${longDate(f.endDate)}, ${relativeDay(f.daysLeft)}.`,
  (f) => `Renewal window open: Unit ${f.unitNo} (${f.tenantName}) runs out ${longDate(f.endDate)}.`,
  (f) => `${f.tenantName} on Unit ${f.unitNo} is up for renewal — lease ends ${relativeDay(f.daysLeft)}.`,
];

const UNIT_VACANT_TEMPLATES: readonly ((facts: UnitVacantFacts) => string)[] = [
  (f) => `Unit ${f.unitNo} at ${f.propertyName} has been vacant ${dayCount(f.daysVacant)}.`,
  (f) => `${f.propertyName} Unit ${f.unitNo} — ${dayCount(f.daysVacant)} with no tenant.`,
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

/** Deterministic choice so the same issue always reads the same way. */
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

/** "today" / "tomorrow" / "in 30 days" — reads better than a bare number. */
function relativeDay(days: number): string {
  if (days <= 0) return 'today';
  if (days === 1) return 'tomorrow';
  return `in ${dayCount(days)}`;
}

function money(value: number): string {
  return `₱${value.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** @db.Date values come back as UTC midnight — format in UTC or the day slips. */
function longDate(date: Date): string {
  return date.toLocaleDateString('en-PH', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}
