import { BillStatus, BillType, PaymentMethod, Prisma, SmsLogStatus } from '@prisma/client';

import { leaseBillSource, ownershipBillSource } from '../../src/modules/bills/bill-source';
import { addDaysUtc, rentDueDate } from '../../src/modules/bills/billing-period.util';
import { ReminderBill, buildReminderBody } from '../../src/modules/bills/payment-reminders.service';
import { UtilityDetailDTO } from '../../src/modules/bills/dto/utility-detail.dto';
import { type UtilityTaxBasis, utilityBillFields } from '../../src/modules/bills/utility-detail.util';
import { prisma } from '../../src/core/database/prisma.client';
import { seedOrgParkingCatalog } from '../../src/modules/rate-plans/parking-catalog.seed';
import { DEFAULT_PROPERTY_TYPE_NAMES } from '../../src/modules/property-types/property-type.defaults';

export type Tx = Prisma.TransactionClient;

export interface SeedContext {
  tx: Tx;
  organizationId: string;
}

export function dateOnly(date: Date): Date {
  return new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
}

export function periodOf(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

export function periodAfter(period: Date, months: number): Date {
  return new Date(Date.UTC(period.getUTCFullYear(), period.getUTCMonth() + months, 1));
}

export function monthsBefore(date: Date, months: number): Date {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const lastDay = new Date(Date.UTC(year, month - months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - months, Math.min(date.getUTCDate(), lastDay)));
}

export function yearsAfter(date: Date, years: number): Date {
  return new Date(Date.UTC(date.getUTCFullYear() + years, date.getUTCMonth(), date.getUTCDate()));
}

/**
 * Reads tenant tables as the organization. Production seeds as a role that
 * row-level security applies to, so a lookup without the context sees no rows:
 * "is the house seeded yet?" would answer no and the seed would insert it twice.
 */
export function readAsOrganization<T>(organizationId: string, read: (tx: Tx) => Promise<T>): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await useOrganizationContext({ tx, organizationId });
    return read(tx);
  });
}

export async function useOrganizationContext(ctx: SeedContext): Promise<void> {
  await ctx.tx.$executeRaw`SELECT set_config('app.current_org_id', ${ctx.organizationId}, true)`;
}

export const PLAN_ASPECT = 16 / 9;

const TRACED_PLAN_ASPECT = 1800 / 1502;

const TRACED_SCALE_X = TRACED_PLAN_ASPECT / PLAN_ASPECT;
const TRACED_OFFSET_X = (1 - TRACED_SCALE_X) / 2;

export function planX(x: number): number {
  return TRACED_OFFSET_X + x * TRACED_SCALE_X;
}

export function singleRentCharge(
  monthlyRent: number,
): { name: string; billType: BillType; amount: number }[] {
  return [{ name: 'Monthly Rent', billType: BillType.RENT, amount: monthlyRent }];
}

export async function ensurePropertyType(
  tx: Tx,
  organizationId: string,
  name: string,
  createdAt: Date,
): Promise<string> {
  await tx.propertyType.createMany({
    data: DEFAULT_PROPERTY_TYPE_NAMES.map((typeName) => ({
      organizationId,
      name: typeName,
      createdAt,
    })),
    skipDuplicates: true,
  });

  const type = await tx.propertyType.findFirst({ where: { organizationId, name } });
  if (!type) throw new Error(`Property type "${name}" is not among the defaults`);
  return type.id;
}

export async function ensureParkingCatalog(
  tx: Tx,
  organizationId: string,
  createdAt: Date,
): Promise<void> {
  await seedOrgParkingCatalog(tx, organizationId, createdAt);
}

export interface RentLease {
  id: string;
  residentId: string;
  dueDay: number;
  startDate: Date;
  endDate: Date;
}

/**
 * How a seeded rent payment was received: cash by default, a check from `check.bank`
 * numbered per period, or online to `destinationId`.
 */
export interface SeedPaymentMethod {
  method?: PaymentMethod;
  destinationId?: string;
  referenceNo?: string;
  check?: { bank: string; numberPrefix: string };
}

export interface RentBillOptions extends SeedPaymentMethod {
  paidOn?: Date;
  partialAmount?: number;
}

function seedCheckNumber(prefix: string, period: Date): string {
  return `${prefix}${period.getUTCFullYear()}${String(period.getUTCMonth() + 1).padStart(2, '0')}`;
}

export async function billRent(
  ctx: SeedContext,
  lease: RentLease,
  period: Date,
  amount: number,
  options: RentBillOptions = {},
): Promise<void> {
  const dueDate = rentDueDate(period, lease.dueDay);
  if (dueDate < lease.startDate || dueDate > lease.endDate) return;

  const settled = options.paidOn != null && options.partialAmount == null;
  const now = new Date();
  const generatedAt = addDaysUtc(dueDate, -7);
  const raisedAt = generatedAt > now ? now : generatedAt;
  const createdAt = options.paidOn && options.paidOn < raisedAt ? options.paidOn : raisedAt;

  const bill = await ctx.tx.bill.create({
    data: {
      organizationId: ctx.organizationId,
      ...leaseBillSource(lease),
      type: BillType.RENT,
      amount,
      dueDate,
      billingPeriod: period,
      status: settled ? BillStatus.PAID : BillStatus.UNPAID,
      paidAt: settled ? options.paidOn : null,
      createdAt,
    },
  });

  const paidAmount = options.partialAmount ?? (options.paidOn ? amount : 0);
  if (paidAmount > 0 && options.paidOn) {
    await ctx.tx.payment.create({
      data: {
        organizationId: ctx.organizationId,
        billId: bill.id,
        amount: paidAmount,
        paidOn: dateOnly(options.paidOn),
        method: options.method ?? PaymentMethod.CASH,
        destinationId: options.method === PaymentMethod.ONLINE ? options.destinationId : null,
        ...(options.method === PaymentMethod.CHECK && options.check
          ? {
              checkNumber: seedCheckNumber(options.check.numberPrefix, period),
              checkBank: options.check.bank,
              checkDate: dateOnly(options.paidOn),
            }
          : {}),
        referenceNo: options.referenceNo,
        createdAt: options.paidOn,
      },
    });
  }
}

export type RentState = 'auto' | 'unpaid' | { partial: number } | { lateBy: number };

export const DEMO_RENT_DUE_OFFSET_DAYS = {
  mariaOverdue: -8,
  laurenPaid: -1,
  anaDueSoon: 3,
  markPartPaid: -14,
  aceDueToday: 0,
  rafaelDueSoon: 9,
} as const;

export const DEMO_RENT_PATTERNS = {
  stable: [-2, -3, -1, -2, -3],
  drift: [0, 2, 6, 14, 25],
  late: [1, 3, 8, 15],
} as const;

function settledLate(pattern: readonly number[]): RentState[] {
  return pattern.map((lateBy) => ({ lateBy }));
}

/** Every billing period from `firstPeriod` through the one `dueDate` falls in. */
export function billingPeriodsThrough(firstPeriod: Date, dueDate: Date): Date[] {
  const lastPeriod = periodOf(dueDate);
  const monthCount =
    (lastPeriod.getUTCFullYear() - firstPeriod.getUTCFullYear()) * 12 +
    lastPeriod.getUTCMonth() -
    firstPeriod.getUTCMonth();
  if (monthCount < 0) throw new Error('The final billing period cannot be before the first period');
  return Array.from({ length: monthCount + 1 }, (_, month) => periodAfter(firstPeriod, month));
}

/**
 * One state per period: the latest is `latestState`, the ones before it settle
 * `historyPattern` days late, and anything older is paid on time.
 */
export function rentStatesEndingWith(
  periods: Date[],
  historyPattern: readonly number[],
  latestState: RentState,
): RentState[] {
  const history = settledLate(historyPattern);
  const historicalPeriodCount = periods.length - 1;
  const patternOffset = historicalPeriodCount - history.length;

  return periods.map((_, index) => {
    if (index === periods.length - 1) return latestState;
    const patternIndex = index - patternOffset;
    return patternIndex >= 0 ? history[patternIndex] : 'auto';
  });
}

export async function billMonths(
  ctx: SeedContext,
  lease: RentLease,
  amount: number,
  periods: Date[],
  today: Date,
  states: RentState[],
  payment: SeedPaymentMethod = {},
): Promise<void> {
  for (const [index, period] of periods.entries()) {
    const state = states[index] ?? 'auto';
    const dueDate = rentDueDate(period, lease.dueDay);

    if (state === 'unpaid') {
      await billRent(ctx, lease, period, amount);
    } else if (typeof state === 'object' && 'lateBy' in state) {
      const paidOn = addDaysUtc(dueDate, state.lateBy);
      if (paidOn <= today) {
        await billRent(ctx, lease, period, amount, { paidOn, ...payment });
      } else {
        await billRent(ctx, lease, period, amount);
      }
    } else if (typeof state === 'object') {
      await billRent(ctx, lease, period, amount, {
        partialAmount: state.partial,
        paidOn: addDaysUtc(today, -3),
        ...payment,
      });
    } else if (dueDate < today) {
      await billRent(ctx, lease, period, amount, { paidOn: dueDate, ...payment });
    } else {
      await billRent(ctx, lease, period, amount);
    }
  }
}

export async function billUtility(
  ctx: SeedContext,
  account: { id: string; residentId: string; dueDay: number; sourceKind?: 'ownership' },
  type: BillType,
  period: Date,
  detail: UtilityDetailDTO,
  paidOn?: Date,
): Promise<void> {
  const { amount, utilityDetail } = utilityBillFields(detail);
  const dueDate = rentDueDate(period, account.dueDay);
  const now = new Date();
  const readOn = addDaysUtc(dueDate, -4);
  const createdAt = readOn > now ? now : readOn;

  const bill = await ctx.tx.bill.create({
    data: {
      organizationId: ctx.organizationId,
      ...(account.sourceKind === 'ownership' ? ownershipBillSource(account) : leaseBillSource(account)),
      type,
      amount,
      dueDate,
      billingPeriod: period,
      utilityDetail,
      status: paidOn ? BillStatus.PAID : BillStatus.UNPAID,
      paidAt: paidOn ?? null,
      createdAt,
    },
  });

  if (paidOn) {
    await ctx.tx.payment.create({
      data: {
        organizationId: ctx.organizationId,
        billId: bill.id,
        amount,
        paidOn: dateOnly(paidOn),
        method: PaymentMethod.CASH,
        createdAt: paidOn,
      },
    });
  }
}

export interface ProviderCycle {
  rate: number;
  totalConsumption: number;
}

const ELECTRICITY_ADMIN_FEE_RATE = 0.05;

/** VAT and withholding on a utility bill, both on the same base. Seeded bills charge none unless given. */
export interface UtilityTaxes {
  vatRate: number;
  whtRate: number;
  taxBasis: UtilityTaxBasis;
}

export function electricity(
  periodFrom: Date,
  periodTo: Date,
  previousReading: number,
  presentReading: number,
  cycle: ProviderCycle,
  taxes: UtilityTaxes = { vatRate: 0, whtRate: 0, taxBasis: 'WHOLE_CHARGE' },
): UtilityDetailDTO {
  return Object.assign(new UtilityDetailDTO(), {
    periodFrom: isoDay(periodFrom),
    periodTo: isoDay(periodTo),
    previousReading,
    presentReading,
    multiplier: cycle.rate,
    adminFeeRate: ELECTRICITY_ADMIN_FEE_RATE,
    ...taxes,
    totalBillAmount: Math.round(cycle.rate * cycle.totalConsumption * 100) / 100,
    totalConsumption: cycle.totalConsumption,
  });
}

export const WATER_RATE_PER_CUBIC_METRE = 35;

export function water(
  periodFrom: Date,
  periodTo: Date,
  previousReading: number,
  presentReading: number,
): UtilityDetailDTO {
  return Object.assign(new UtilityDetailDTO(), {
    periodFrom: isoDay(periodFrom),
    periodTo: isoDay(periodTo),
    previousReading,
    presentReading,
    multiplier: WATER_RATE_PER_CUBIC_METRE,
    adminFeeRate: 0,
    vatRate: 0,
    whtRate: 0,
  });
}

function isoDay(date: Date): string {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  )
    .toISOString()
    .slice(0, 10);
}

export async function seedReminderLadder(
  ctx: SeedContext,
  organizationName: string,
  bill: { id: string; type: BillType; amount: number; dueDate: Date },
  resident: { firstName: string; contactNo: string },
  unitNo: string,
  paidSoFar: number,
  until: Date,
  failStage?: string,
): Promise<void> {
  const stages: { stage: string; at: Date }[] = [
    { stage: 'PRE_DUE', at: addDaysUtc(bill.dueDate, -3) },
    { stage: 'DUE', at: bill.dueDate },
    ...Array.from({ length: 12 }, (_, index) => ({
      stage: `OVERDUE_${index + 1}`,
      at: addDaysUtc(bill.dueDate, 7 * (index + 1)),
    })),
  ];

  const reminderBill: ReminderBill = {
    id: bill.id,
    type: bill.type,
    chargeName: null,
    amount: new Prisma.Decimal(bill.amount),
    dueDate: bill.dueDate,
    payments: paidSoFar > 0 ? [{ amount: new Prisma.Decimal(paidSoFar) }] : [],
    resident,
    lease: { unit: { unitNo } },
    ownership: null,
  };

  for (const { stage, at } of stages) {
    if (at > until) break;
    const failed = stage === failStage;
    await ctx.tx.smsLog.create({
      data: {
        organizationId: ctx.organizationId,
        billId: bill.id,
        reminderStage: stage,
        recipient: `63${resident.contactNo.slice(1)}`,
        body: buildReminderBody(reminderBill, organizationName, at),
        status: failed ? SmsLogStatus.FAILED : SmsLogStatus.SENT,
        providerMessageId: failed ? null : `seed-${bill.id.slice(0, 8)}-${stage}`,
        error: failed ? 'Semaphore HTTP 400' : null,
        createdAt: at,
      },
    });
  }
}
