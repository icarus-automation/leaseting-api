import { dateOnlyToday } from '../../../src/common/utils/date.util';
import { greetingName } from '../../../src/common/utils/greeting-name.util';
import { EvalClient, type Page } from './kit-eval.http';
import type { Truth } from './kit-eval.types';

/** A refresh asks the model for the brief's wording, so it gets longer than a plain read. */
const BRIEF_TIMEOUT_MS = 60_000;

/** The seeded logins (prisma/seeds/accounts.ts), overridable for another seeded database. */
export const OWNER = {
  email: process.env.KIT_EVAL_EMAIL ?? 'admin@leaseting.com',
  password: process.env.KIT_EVAL_PASSWORD ?? process.env.SEED_PASSWORD ?? 'admin123',
};
const ATTENDANT = {
  email: process.env.KIT_EVAL_ATTENDANT_EMAIL ?? 'parkingattendant@leaseting.com',
  password: process.env.KIT_EVAL_ATTENDANT_PASSWORD ?? process.env.SEED_PARKING_PASSWORD ?? 'parking123',
};

const PAGE_LIMIT = 50;
const OVERRIDE_ACTION = 'PARKING_RATE_OVERRIDDEN';
const DAY_MS = 86_400_000;

/** The tenant who moves out when the seeded data has no ended lease to ask about. */
const FORMER_TENANT = { firstName: 'Nora', lastName: 'Villanueva', contactNo: '+63 917 555 0142' };
const FORMER_LEASE = { monthlyRent: 8_000, dueDay: 5, startedDaysAgo: 90, termDays: 365 };

interface ResidentRow {
  id: string;
  firstName: string;
  lastName: string;
  contactNo: string;
  outstandingBalance: string | number;
  maxDaysOverdue: number;
}

interface LeaseRow {
  id: string;
  endDate: string;
  terminatedAt: string | null;
  resident: { id: string; firstName: string; lastName: string };
  unit: { id: string; unitNo: string; property: { id: string; name: string } };
}

interface UnitRow {
  id: string;
  unitNo: string;
  property: { id: string; name: string };
}

interface Summary {
  collectedToday: string;
  paidExitsToday: number;
  inParkCount: number;
}

/**
 * Reads what the app's screens show about the seeded data, after making sure
 * there is a plan switch at Vehicle Out to search for.
 */
export async function readTruth(owner: EvalClient): Promise<Truth> {
  const override = await ensurePlanSwitch(owner);
  await ensureEndedLease(owner);
  const [summary, debtors, overdue, active, expiring, attention, units, archivedUnits, leases, ended] = await Promise.all([
    owner.get<Summary>('/parking-overview/summary'),
    allPages<ResidentRow>(owner, '/residents', { hasBalance: true }),
    allPages<ResidentRow>(owner, '/residents', { hasBalance: true, overdueOnly: true }),
    owner.get<Page<ResidentRow>>('/residents', { scope: 'active', limit: 1 }),
    allPages<LeaseRow>(owner, '/leases', { active: true, expiringInDays: 30 }),
    readAttention(owner),
    owner.get<UnitRow[]>('/units'),
    owner.get<UnitRow[]>('/units', { scope: 'archived' }),
    allPages<LeaseRow>(owner, '/leases', { active: true }),
    endedLeases(owner),
  ]);

  return {
    collectedToday: Number(summary.collectedToday),
    paidExitsToday: summary.paidExitsToday,
    inParkCount: summary.inParkCount,
    activeTenants: active.meta.total,
    debtor: pickDebtor(debtors),
    overdueTenants: overdue.map(fullName),
    expiringLeases30: { total: expiring.length, tenants: expiring.map((lease) => fullName(lease.resident)) },
    override,
    attention,
    unitTenant: pickUnitTenant(leases, [...units, ...archivedUnits], debtors),
    pastLease: pickPastLease(ended, leases),
    propertyDebtors: await readPropertyDebtors(owner, debtors),
  };
}

/** Unit numbers as Kit matches them, ignoring case. */
function unitKey(unitNo: string): string {
  return unitNo.trim().toLowerCase();
}

/**
 * A unit someone rents now whose number no other unit has, archived ones
 * included, so "who is in <number>" has one answer. One that owes comes first,
 * so a follow-up about the balance has a figure to give.
 */
function pickUnitTenant(leases: LeaseRow[], units: UnitRow[], debtors: ResidentRow[]): Truth['unitTenant'] {
  const numbered = new Map<string, number>();
  for (const unit of units) numbered.set(unitKey(unit.unitNo), (numbered.get(unitKey(unit.unitNo)) ?? 0) + 1);
  const leasesOnUnit = new Map<string, number>();
  for (const lease of leases) leasesOnUnit.set(lease.unit.id, (leasesOnUnit.get(lease.unit.id) ?? 0) + 1);
  const balanceOf = (residentId: string) => Number(debtors.find((debtor) => debtor.id === residentId)?.outstandingBalance ?? 0);

  const candidates = leases
    .filter((lease) => numbered.get(unitKey(lease.unit.unitNo)) === 1 && leasesOnUnit.get(lease.unit.id) === 1)
    .sort((a, b) => balanceOf(b.resident.id) - balanceOf(a.resident.id) || a.unit.unitNo.localeCompare(b.unit.unitNo));
  const lease = candidates[0];
  if (!lease) throw new Error('No occupied unit has a number of its own, so a unit-number question has no single answer.');
  return {
    unitNo: lease.unit.unitNo,
    propertyName: lease.unit.property.name,
    tenant: fullName(lease.resident),
    balance: balanceOf(lease.resident.id),
  };
}

/** Leases that are over: terminated, or past their end date. */
async function endedLeases(owner: EvalClient): Promise<LeaseRow[]> {
  const today = dateOnlyToday().toISOString().slice(0, 10);
  const leases = await allPages<LeaseRow>(owner, '/leases', { active: false });
  return leases.filter((lease) => lease.terminatedAt !== null || lease.endDate.slice(0, 10) < today);
}

/**
 * A unit with an ended lease, and everyone whose lease on it ended. A
 * terminated lease comes first, then a former tenant who rents nothing now.
 */
function pickPastLease(ended: LeaseRow[], active: LeaseRow[]): Truth['pastLease'] {
  const renting = new Set(active.map((lease) => lease.resident.id));
  const rank = (lease: LeaseRow) => (lease.terminatedAt ? 0 : 2) + (renting.has(lease.resident.id) ? 1 : 0);
  const lease = [...ended].sort((a, b) => rank(a) - rank(b))[0];
  if (!lease) throw new Error('No lease has ended, and none could be recorded.');
  const onUnit = ended.filter((other) => other.unit.id === lease.unit.id);
  return {
    unitNo: lease.unit.unitNo,
    propertyName: lease.unit.property.name,
    tenants: [...new Set(onUnit.map((other) => fullName(other.resident)))],
    terminated: lease.terminatedAt !== null,
  };
}

/**
 * Makes sure some lease has ended, so Kit can be asked about a former tenant:
 * a tenant moves into a vacant unit, and the lease is ended early, through the
 * same endpoints the Leases screen uses.
 */
async function ensureEndedLease(owner: EvalClient): Promise<void> {
  if ((await endedLeases(owner)).length > 0) return;
  const [vacant] = await owner.get<UnitRow[]>('/units', { occupancy: 'VACANT' });
  if (!vacant) throw new Error('No lease has ended and no unit is vacant to record a move-out on.');

  const today = dateOnlyToday().getTime();
  const resident = await owner.post<{ id: string }>('/residents', FORMER_TENANT);
  const lease = await owner.post<{ id: string }>('/leases', {
    unitId: vacant.id,
    residentId: resident.id,
    startDate: isoDay(today - FORMER_LEASE.startedDaysAgo * DAY_MS),
    endDate: isoDay(today + (FORMER_LEASE.termDays - FORMER_LEASE.startedDaysAgo) * DAY_MS),
    monthlyRent: FORMER_LEASE.monthlyRent,
    dueDay: FORMER_LEASE.dueDay,
  });
  await owner.post(`/leases/${lease.id}/terminate`, {});
}

/**
 * The property with the most tenants who owe, those tenants, and the ones who
 * owe only at other properties, which an answer about this property must leave out.
 */
async function readPropertyDebtors(owner: EvalClient, debtors: ResidentRow[]): Promise<Truth['propertyDebtors']> {
  const properties = await allPages<PropertyRow>(owner, '/properties', { scope: 'active' });
  const byProperty = await Promise.all(
    properties.map(async (property) => ({
      property,
      tenants: (await allPages<ResidentRow>(owner, '/residents', { hasBalance: true, propertyId: property.id })).map(fullName),
    })),
  );
  const [pick] = byProperty.sort((a, b) => b.tenants.length - a.tenants.length);
  if (!pick || pick.tenants.length === 0) throw new Error('No property has a tenant who owes.');
  const here = new Set(pick.tenants);
  return {
    propertyName: pick.property.name,
    tenants: pick.tenants,
    elsewhere: [...new Set(debtors.map(fullName))].filter((name) => !here.has(name)),
  };
}

function isoDay(at: number): string {
  return new Date(at).toISOString().slice(0, 10);
}

interface PropertyRow {
  id: string;
  name: string;
}

interface Brief {
  propertyName: string;
  items: { title: string }[];
}

interface Session {
  user: { name: string };
}

/**
 * Today's morning brief for every property, refreshed through the API so it
 * exists at any hour, and the name Kit should greet the owner by.
 */
async function readAttention(owner: EvalClient): Promise<Truth['attention']> {
  const [properties, session] = await Promise.all([
    allPages<PropertyRow>(owner, '/properties', { scope: 'active' }),
    owner.get<Session>('/auth/get-session'),
  ]);
  const briefs: Brief[] = [];
  for (const property of properties) {
    briefs.push(await owner.post<Brief>('/morning-briefs/refresh', { propertyId: property.id }, BRIEF_TIMEOUT_MS));
  }
  const greeting = greetingName(session.user.name);
  if (!greeting) throw new Error(`The owner's name "${session.user.name}" gives no greeting name.`);
  return {
    titles: briefs
      .sort((a, b) => a.propertyName.localeCompare(b.propertyName))
      .flatMap((brief) => brief.items.map((item) => item.title)),
    greeting,
  };
}

/** The largest balance whose name no other tenant with a balance shares, so a question about it is unambiguous. */
function pickDebtor(residents: ResidentRow[]): Truth['debtor'] {
  const counts = new Map<string, number>();
  for (const resident of residents) counts.set(fullName(resident), (counts.get(fullName(resident)) ?? 0) + 1);
  const unique = residents
    .filter((resident) => counts.get(fullName(resident)) === 1 && Number(resident.outstandingBalance) > 0)
    .sort((a, b) => Number(b.outstandingBalance) - Number(a.outstandingBalance));
  const debtor = unique[0];
  if (!debtor) throw new Error('The seeded data has no tenant with a balance and a unique name.');
  return { name: fullName(debtor), balance: Number(debtor.outstandingBalance), contactNo: debtor.contactNo };
}

interface AuditRow {
  action: string;
  /** For a stay: "PLATE · TICKET". */
  target: { label: string | null };
}

interface Terminal {
  id: string;
  isActive: boolean;
}

interface Shift {
  id: string;
  terminalId: string;
}

interface Stay {
  id: string;
  plateNumber: string;
  terminalId: string;
}

interface Quote {
  ratePlanId: string;
  feeAmount: string;
}

interface FeePreview {
  bestRate: Quote | null;
  quotes: Quote[];
}

/**
 * Makes sure the Audit log has a plan switch at Vehicle Out: an attendant
 * charges an open stay on a dearer plan than the best rate, through the same
 * endpoints the terminal uses. Returns the switched stay's plate.
 */
async function ensurePlanSwitch(owner: EvalClient): Promise<Truth['override']> {
  const existing = await owner.get<Page<AuditRow>>('/audit-events', { action: OVERRIDE_ACTION, limit: 1 });
  const known = existing.data[0];
  if (known) return { plate: plateOf(known) };

  const attendant = await EvalClient.signIn(owner.baseUrl, ATTENDANT.email, ATTENDANT.password);
  const terminals = await owner.get<Terminal[]>('/parking-terminals');
  const stays = await attendant.get<Stay[]>('/parking/sessions', { status: 'OPEN' });

  for (const stay of stays) {
    const preview = await attendant.get<FeePreview>(`/parking/sessions/${stay.id}/fee-preview`);
    const best = preview.bestRate ? Number(preview.bestRate.feeAmount) : null;
    const dearer = preview.quotes.find((quote) => best !== null && Number(quote.feeAmount) > best);
    if (!dearer) continue;

    const terminal = terminals.find((candidate) => candidate.id === stay.terminalId && candidate.isActive);
    if (!terminal) continue;
    const shift = await openShift(attendant, terminal.id);
    await attendant.post(`/parking/sessions/${stay.id}/exit`, {
      shiftId: shift.id,
      amountTendered: Number(dearer.feeAmount),
      ratePlanId: dearer.ratePlanId,
      method: 'CASH',
    });
    return { plate: stay.plateNumber };
  }
  throw new Error('No open stay has a dearer plan than its best rate, so no plan switch could be recorded.');
}

async function openShift(attendant: EvalClient, terminalId: string): Promise<Shift> {
  const current = await attendant.get<Shift | null>('/parking/shifts/current');
  if (current && current.terminalId === terminalId) return current;
  if (current) throw new Error('The attendant has a shift open at another terminal. Close it and run again.');
  return attendant.post<Shift>('/parking/shifts', { terminalId });
}

/** The plate an override entry is about: its target reads "PLATE · TICKET". */
function plateOf(event: AuditRow): string {
  const plate = event.target.label?.split('·')[0]?.trim();
  if (!plate) throw new Error('The override entry names no stay.');
  return plate;
}

async function allPages<T>(client: EvalClient, path: string, query: Record<string, string | number | boolean>): Promise<T[]> {
  const rows: T[] = [];
  for (let page = 1; ; page += 1) {
    const result = await client.get<Page<T>>(path, { ...query, page, limit: PAGE_LIMIT });
    rows.push(...result.data);
    if (page >= result.meta.lastPage) return rows;
  }
}

function fullName(person: { firstName: string; lastName: string }): string {
  return `${person.firstName} ${person.lastName}`.replace(/\s+/g, ' ').trim();
}
