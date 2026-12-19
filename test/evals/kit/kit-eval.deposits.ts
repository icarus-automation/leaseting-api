import { dateOnlyToday } from '../../../src/common/utils/date.util';
import { type EvalClient, allPages, fullName } from './kit-eval.http';
import type { Truth } from './kit-eval.types';

type DepositTruth = Truth['deposits'];

const DAY_MS = 86_400_000;

/** A current tenant's deposit, and the part of it applied to one of their unpaid bills. */
const CURRENT_DEPOSIT = { amount: 15_000, applied: 2_500 };

/** Who moves out with money still held, when no ended lease holds any yet. */
const MOVED_OUT_TENANT = { firstName: 'Celestino', lastName: 'Barrameda', contactNo: '+63 917 555 0177' };
const MOVED_OUT_LEASE = { monthlyRent: 9_000, dueDay: 5, startedDaysAgo: 60, daysLeft: 7, deposit: 10_000 };

/** Made only when the organization tracks no charge item as a refundable deposit. */
const DEPOSIT_ITEM = { name: 'Damage Deposit', billType: 'OTHER', frequency: 'ONE_TIME', isDeposit: true };

const EVAL_NOTE = 'Recorded by the Kit eval';

type LeaseStatus = 'UPCOMING' | 'ACTIVE' | 'ENDED' | 'TERMINATED';

interface HeldRow {
  leaseId: string;
  residentName: string;
  unitNo: string;
  leaseStatus: LeaseStatus;
  applied: string;
  balance: string;
}

interface LeaseRow {
  id: string;
  resident: { firstName: string; lastName: string };
  unit: { unitNo: string };
}

interface LeaseSpan {
  startDate: string;
  endDate: string;
  terminatedAt: string | null;
}

interface ResidentRow {
  id: string;
  firstName: string;
  lastName: string;
}

interface BillRow {
  id: string;
  type: string;
  isDeposit: boolean;
  balance: string;
  label: string;
}

interface LeaseDeposit {
  heldBalance: string;
  applied: string;
  transactions: { type: string; isReversed: boolean; bill: { label: string } | null }[];
}

interface ChargeItem {
  id: string;
  isDeposit: boolean;
  isArchived: boolean;
}

/**
 * Deposits for Kit to be asked about: the seed records none. A current tenant
 * whose deposit was partly applied to a bill, and a tenant who moved out with
 * money still held, each found on the Deposits held report or recorded through
 * the same endpoints the lease page uses. A rerun finds what the last run made.
 */
export async function readDeposits(owner: EvalClient): Promise<DepositTruth> {
  let picked = await pickDeposits(owner);
  if (!picked.current || !picked.movedOut) {
    if (!picked.current) await recordCurrent(owner, picked.rows, picked.names);
    if (!picked.movedOut) await recordMovedOut(owner);
    picked = await pickDeposits(owner);
  }
  const { current, movedOut } = picked;
  if (!current || !movedOut) throw new Error('The deposits recorded for the eval are not on the Deposits held report.');

  const deposit = await owner.get<LeaseDeposit>(`/leases/${current.leaseId}/deposit`);
  const application = deposit.transactions.find((entry) => entry.type === 'APPLY_TO_BILL' && !entry.isReversed && entry.bill);
  if (!application?.bill) throw new Error(`${current.residentName}'s deposit has no application to a bill.`);

  return {
    current: {
      tenant: current.residentName,
      unitNo: current.unitNo,
      heldNow: Number(deposit.heldBalance),
      applied: Number(deposit.applied),
      appliedTo: application.bill.label,
    },
    movedOut: { tenant: movedOut.residentName, unitNo: movedOut.unitNo, heldNow: Number(movedOut.balance) },
  };
}

interface Picked {
  rows: HeldRow[];
  names: Map<string, number>;
  current?: HeldRow;
  movedOut?: HeldRow;
}

/** The report's leases fit to ask about by tenant name: one current with an application, one moved out holding money. */
async function pickDeposits(owner: EvalClient): Promise<Picked> {
  const [rows, names] = await Promise.all([heldRows(owner), nameCounts(owner)]);
  const askable = (row: HeldRow) => Number(row.balance) > 0 && names.get(row.residentName) === 1;
  return {
    rows,
    names,
    current: rows.find((row) => askable(row) && row.leaseStatus === 'ACTIVE' && Number(row.applied) > 0),
    movedOut: rows.find((row) => askable(row) && isMovedOut(row)),
  };
}

function isMovedOut(row: HeldRow): boolean {
  return row.leaseStatus === 'ENDED' || row.leaseStatus === 'TERMINATED';
}

async function heldRows(owner: EvalClient): Promise<HeldRow[]> {
  return (await owner.get<{ rows: HeldRow[] }>('/reports/deposits-held')).rows;
}

/** How many leases, current or past, carry each tenant name: a question by name needs one. */
async function nameCounts(owner: EvalClient): Promise<Map<string, number>> {
  const leases = await allPages<LeaseRow>(owner, '/leases', {});
  const tenants = new Map<string, Set<string>>();
  for (const lease of leases) {
    const name = fullName(lease.resident);
    tenants.set(name, (tenants.get(name) ?? new Set()).add(lease.id));
  }
  const counts = new Map<string, number>();
  for (const [name, ids] of tenants) counts.set(name, ids.size);
  return counts;
}

/**
 * A current tenant with an unpaid bill, a name of their own and no deposit yet:
 * a deposit is charged, paid in full, then part of it is applied to the bill.
 * A rent bill comes first: "Rent" is a bill Kit can name, where "Other Charges" says nothing.
 */
async function recordCurrent(owner: EvalClient, rows: HeldRow[], names: Map<string, number>): Promise<void> {
  const withDeposit = new Set(rows.map((row) => row.leaseId));
  const leases = await allPages<LeaseRow>(owner, '/leases', { active: true });
  let fallback: { leaseId: string; bill: BillRow } | undefined;

  for (const lease of leases) {
    if (withDeposit.has(lease.id) || names.get(fullName(lease.resident)) !== 1) continue;
    const bills = await allPages<BillRow>(owner, '/bills', { leaseId: lease.id, status: 'UNPAID' });
    const open = bills.filter((candidate) => !candidate.isDeposit && Number(candidate.balance) > 0);
    const rent = open.find((candidate) => candidate.type === 'RENT');
    if (rent) return applyDeposit(owner, lease.id, rent);
    if (open[0]) fallback ??= { leaseId: lease.id, bill: open[0] };
  }
  if (fallback) return applyDeposit(owner, fallback.leaseId, fallback.bill);
  throw new Error('No current tenant with a name of their own has an unpaid bill to apply a deposit to.');
}

async function applyDeposit(owner: EvalClient, leaseId: string, bill: BillRow): Promise<void> {
  await chargeAndPay(owner, leaseId, await depositItemId(owner), CURRENT_DEPOSIT.amount);
  await owner.post(`/leases/${leaseId}/deposit/applications`, {
    billId: bill.id,
    amount: Math.min(CURRENT_DEPOSIT.applied, Number(bill.balance)),
    note: EVAL_NOTE,
  });
}

/** A tenant moves into a vacant unit, pays a deposit, and the lease is ended early with it still held. */
async function recordMovedOut(owner: EvalClient): Promise<void> {
  const free = await freeUnit(owner);
  const residentId = await movedOutResidentId(owner);
  const lease = await owner.post<{ id: string }>('/leases', {
    unitId: free.unitId,
    residentId,
    startDate: free.startDate,
    endDate: free.endDate,
    monthlyRent: MOVED_OUT_LEASE.monthlyRent,
    dueDay: MOVED_OUT_LEASE.dueDay,
  });
  await chargeAndPay(owner, lease.id, await depositItemId(owner), MOVED_OUT_LEASE.deposit);
  await owner.post(`/leases/${lease.id}/terminate`, {});
}

interface FreeUnit {
  unitId: string;
  startDate: string;
  endDate: string;
}

/** A vacant unit with room for a lease that has already started: a vacant unit can still have a lease that just ended. */
async function freeUnit(owner: EvalClient): Promise<FreeUnit> {
  const vacant = await owner.get<{ id: string }[]>('/units', { occupancy: 'VACANT' });
  for (const unit of vacant) {
    const span = freeSpan(await allPages<LeaseSpan>(owner, '/leases', { unitId: unit.id }));
    if (span) return { unitId: unit.id, ...span };
  }
  throw new Error('No vacant unit has room for a lease that started before today, to record a move-out with a deposit on.');
}

/**
 * Days for the moved-out lease on one unit: up to MOVED_OUT_LEASE.startedDaysAgo
 * back, starting after the unit's last lease ended, and clear of any lease to come.
 * Null when that lease would not have started by yesterday.
 */
function freeSpan(leases: LeaseSpan[]): { startDate: string; endDate: string } | null {
  const today = dateOnlyToday().getTime();
  const todayIso = isoDay(today);
  const held = leases.filter((lease) => !lease.terminatedAt);
  const lastEnd = held
    .map((lease) => lease.endDate.slice(0, 10))
    .filter((end) => end < todayIso)
    .reduce((latest, end) => (end > latest ? end : latest), '');

  const earliest = today - MOVED_OUT_LEASE.startedDaysAgo * DAY_MS;
  const start = lastEnd ? Math.max(earliest, Date.parse(lastEnd) + DAY_MS) : earliest;
  if (start > today - DAY_MS) return null;

  const startDate = isoDay(start);
  const endDate = isoDay(today + MOVED_OUT_LEASE.daysLeft * DAY_MS);
  const clashes = held.some((lease) => lease.startDate.slice(0, 10) <= endDate && lease.endDate.slice(0, 10) >= startDate);
  return clashes ? null : { startDate, endDate };
}

/** The eval's moved-out tenant, made once: a second person of that name would make a question by name ambiguous. */
async function movedOutResidentId(owner: EvalClient): Promise<string> {
  const name = fullName(MOVED_OUT_TENANT);
  const found = await allPages<ResidentRow>(owner, '/residents', { q: MOVED_OUT_TENANT.lastName, scope: 'all' });
  const existing = found.find((resident) => fullName(resident) === name);
  if (existing) return existing.id;
  return (await owner.post<{ id: string }>('/residents', MOVED_OUT_TENANT)).id;
}

/** Posts a deposit charge and records its payment in full, so the lease holds it. */
async function chargeAndPay(owner: EvalClient, leaseId: string, chargeItemId: string, amount: number): Promise<void> {
  const today = isoDay(dateOnlyToday().getTime());
  const bill = await owner.post<{ id: string }>(`/leases/${leaseId}/deposit/charges`, { chargeItemId, amount, dueDate: today });
  await owner.post(`/bills/${bill.id}/payments`, { amount, paidOn: today, method: 'CASH', notes: EVAL_NOTE });
}

/** A charge item tracked as a refundable deposit, made when there is none. */
async function depositItemId(owner: EvalClient): Promise<string> {
  const items = await owner.get<ChargeItem[]>('/charge-items');
  const item = items.find((candidate) => candidate.isDeposit && !candidate.isArchived);
  if (item) return item.id;
  return (await owner.post<ChargeItem>('/charge-items', DEPOSIT_ITEM)).id;
}

function isoDay(at: number): string {
  return new Date(at).toISOString().slice(0, 10);
}
