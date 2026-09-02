import { BillStatus, BillType, PaymentMethod, Prisma, SmsLogStatus } from '@prisma/client';

import { addDaysUtc, rentDueDate } from '../../src/modules/bills/billing-period.util';
import { ReminderBill, buildReminderBody } from '../../src/modules/bills/payment-reminders.service';
import { UtilityDetailDTO } from '../../src/modules/bills/dto/utility-detail.dto';
import {
  computeUtilityBreakdown,
  toUtilityDetailJson,
} from '../../src/modules/bills/utility-detail.util';
import { DEFAULT_CHARGE_ITEMS } from '../../src/modules/charge-items/charge-item.defaults';
import { seedOrgParkingCatalog } from '../../src/modules/rate-plans/parking-catalog.seed';
import { DEFAULT_PROPERTY_TYPE_NAMES } from '../../src/modules/property-types/property-type.defaults';

/**
 * Fixture machinery for the production opening seed (prisma/seeds/prod-data.ts).
 *
 * Bills, payments and reminder texts are built through the same utilities the
 * app itself uses (`rentDueDate`, `computeUtilityBreakdown`,
 * `buildReminderBody`), so seeded figures reconcile against the UI rather than
 * merely looking plausible.
 *
 * Every date helper here works in UTC. Dates land in @db.Date columns, which
 * Prisma reads back as UTC midnight, and doing the month or day arithmetic in
 * local time would shift the whole fixture by a day on a machine west of UTC.
 */
export type Tx = Prisma.TransactionClient;

export interface SeedContext {
  tx: Tx;
  organizationId: string;
}

/** UTC midnight, matching how Prisma returns @db.Date columns. */
export function dateOnly(date: Date): Date {
  return new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
}

/** First of the month containing `date`, as a billing period key. */
export function periodOf(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

/** The billing period `months` after `period`. Negative counts backwards. */
export function periodAfter(period: Date, months: number): Date {
  return new Date(Date.UTC(period.getUTCFullYear(), period.getUTCMonth() + months, 1));
}

/** The same day of the month `months` earlier, clamped to a shorter month. */
export function monthsBefore(date: Date, months: number): Date {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const lastDay = new Date(Date.UTC(year, month - months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - months, Math.min(date.getUTCDate(), lastDay)));
}

/** The same date `years` later. Used for one-year lease terms. */
export function yearsAfter(date: Date, years: number): Date {
  return new Date(Date.UTC(date.getUTCFullYear() + years, date.getUTCMonth(), date.getUTCDate()));
}

/**
 * Sets the RLS org context on the transaction's connection.
 *
 * Required before the first write: every table this file touches is FORCE ROW
 * LEVEL SECURITY, so in production, where the app connects as a non-superuser
 * role, an insert without `app.current_org_id` fails the WITH CHECK policy
 * outright. Locally the superuser bypasses RLS and this is a no-op, which is
 * exactly why it is easy to forget.
 */
export async function useOrganizationContext(ctx: SeedContext): Promise<void> {
  await ctx.tx.$executeRaw`SELECT set_config('app.current_org_id', ${ctx.organizationId}, true)`;
}

/**
 * Ratio every floor plan is framed to at upload. Mirrors FLOOR_PLAN_ASPECT in
 * the app (src/app/modules/properties/floor-plan.constants.ts).
 */
export const PLAN_ASPECT = 16 / 9;

/** prisma/assets/sample-floor.png, the drawing both seeds' outlines were traced on. */
const TRACED_PLAN_ASPECT = 1800 / 1502;

const TRACED_SCALE_X = TRACED_PLAN_ASPECT / PLAN_ASPECT;
const TRACED_OFFSET_X = (1 - TRACED_SCALE_X) / 2;

/**
 * Maps an x traced against sample-floor.png into the 16:9 space plans are
 * framed to now.
 *
 * The traced drawing is far taller than 16:9 (1.198 against 1.778). Fitted
 * whole into the wider frame it sits at full height in a centred band of the
 * width, so y is untouched and x is scaled into that band. Outline points are
 * normalized against the framed image, so leaving x alone would smear every
 * room across the full width of the new plan.
 *
 * The seed does not write a plan image, since the real one is uploaded through
 * the app, so this holds only if that upload is the same drawing fitted
 * (padded left and right) to 16:9. A tighter crop, or a different drawing,
 * means re-mapping the units in the app, which is the authority on its own
 * geometry anyway.
 */
export function planX(x: number): number {
  return TRACED_OFFSET_X + x * TRACED_SCALE_X;
}

/**
 * The itemised breakdown a lease written through the onboarding wizard carries.
 * Seeded leases get a single "Monthly Rent" line so `rentCharges` is never the
 * odd one out, and the unit panel and statements read the same shape everywhere.
 */
export function singleRentCharge(
  monthlyRent: number,
): { name: string; billType: BillType; amount: number }[] {
  return [{ name: 'Monthly Rent', billType: BillType.RENT, amount: monthlyRent }];
}

/** Creates the org's starter charge catalogue once. Safe to call repeatedly. */
export async function ensureChargeItems(
  tx: Tx,
  organizationId: string,
  createdAt: Date,
): Promise<void> {
  await tx.chargeItem.createMany({
    data: DEFAULT_CHARGE_ITEMS.map((item) => ({ organizationId, ...item, createdAt })),
    skipDuplicates: true,
  });
}

/** Creates the org's default property types once, and returns the one asked for. */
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

/** Creates the org's starter vehicle types and rate plans once. Safe to re-run. */
export async function ensureParkingCatalog(
  tx: Tx,
  organizationId: string,
  createdAt: Date,
): Promise<void> {
  await seedOrgParkingCatalog(tx, organizationId, createdAt);
}

export interface RentLease {
  id: string;
  dueDay: number;
  startDate: Date;
  endDate: Date;
}

export interface RentBillOptions {
  /** Left unpaid when omitted, which is what makes a bill overdue or due soon. */
  paidOn?: Date;
  method?: PaymentMethod;
  referenceNo?: string;
  /** Part payment: records this much and leaves the bill open. */
  partialAmount?: number;
}

/**
 * One month of rent, optionally settled. Carries billingPeriod so the nightly
 * RentBillingService recognises the month as already billed and leaves it
 * alone. Without that, every gap month gets backfilled as unpaid on the next
 * boot, which quietly turns a "due soon" tenant into an overdue one.
 *
 * Periods outside the lease term are skipped rather than billed, mirroring the
 * same guard in RentBillingService: a lease starting on the 22nd owes nothing
 * for a due date on the 10th.
 */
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
  // Rent appears a week ahead of its due date, matching the generation lead,
  // but never after the payment that settled it, which would read as a receipt
  // predating its own bill, and never after today, which would date a row into
  // the future and drop it out of every "as of now" list it belongs in.
  const now = new Date();
  const generatedAt = addDaysUtc(dueDate, -7);
  const raisedAt = generatedAt > now ? now : generatedAt;
  const createdAt = options.paidOn && options.paidOn < raisedAt ? options.paidOn : raisedAt;

  const bill = await ctx.tx.bill.create({
    data: {
      organizationId: ctx.organizationId,
      leaseId: lease.id,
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
        referenceNo: options.referenceNo,
        createdAt: options.paidOn,
      },
    });
  }
}

/**
 * What happened to one month's rent.
 *
 * `auto` settles it on the due date once that date has passed and leaves it
 * open if it has not, so the same fixture reads correctly whatever day it is
 * run on. `unpaid` leaves it open, `{ partial }` records part of it, and
 * `{ lateBy }` settles it that many days after the due date, negative for an
 * early payer. That last one is what lets the seed lay down a payment pattern
 * rather than a single state, and so makes the delinquency bands demonstrable
 * on a fresh install.
 */
export type RentState = 'auto' | 'unpaid' | { partial: number } | { lateBy: number };

/**
 * The payment patterns the production seed lays down, one per demo tenant.
 *
 * Exported so they are asserted rather than assumed:
 * src/modules/leases/risk/seeded-bands.spec.ts runs the real banding functions
 * over these and fails if any of the three stops landing in its own band. A
 * threshold nudged in risk-band.util.ts would otherwise quietly collapse the
 * demo into three identical badges, and the first anyone would know is halfway
 * through showing it to someone.
 *
 * Five settled months rather than seven. Three is the shortest run a trend can
 * be read from, so five still leaves room to spare while cutting a fifth of
 * the rows out of every list these tenants appear in.
 */
export const DEMO_RENT_PATTERNS = {
  /** 101 Juan, always a day or three early. Reads as Stable. */
  stable: [-2, -3, -1, -2, -3],
  /**
   * 105 Mark, every month paid, each one later than the last.
   *
   * Invisible to an arrears report by construction: nothing here is ever
   * overdue at the point it settles. The badge is earned by the slope alone,
   * and the slope is steep enough that the part-paid current month only has to
   * be a week past due for the band to hold.
   */
  drift: [0, 2, 6, 14, 25],
  /** 102 Maria, slipping for four months, then two missed outright. */
  highRisk: [1, 3, 8, 15],
} as const;

export async function billMonths(
  ctx: SeedContext,
  lease: RentLease,
  amount: number,
  periods: Date[],
  today: Date,
  states: RentState[],
  payment: { method?: PaymentMethod; referenceNo?: string } = {},
): Promise<void> {
  for (const [index, period] of periods.entries()) {
    const state = states[index] ?? 'auto';
    const dueDate = rentDueDate(period, lease.dueDay);

    if (state === 'unpaid') {
      await billRent(ctx, lease, period, amount);
    } else if (typeof state === 'object' && 'lateBy' in state) {
      const paidOn = addDaysUtc(dueDate, state.lateBy);
      // A payment dated in the future is not a payment. The month whose rent
      // has been raised but not yet reached its due date falls through to
      // `unpaid`, which is the true state of every ledger mid-month.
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

/**
 * A sub-metered utility bill, priced through the same breakdown the app uses
 * so the figures reconcile against the UI instead of merely looking plausible.
 */
export async function billUtility(
  ctx: SeedContext,
  lease: { id: string; dueDay: number },
  type: BillType,
  period: Date,
  detail: UtilityDetailDTO,
  paidOn?: Date,
): Promise<void> {
  const breakdown = computeUtilityBreakdown(detail);
  const dueDate = rentDueDate(period, lease.dueDay);
  // Meters are read a few days before the bill falls due, and never in the
  // future: a row dated ahead of today drops out of every "as of now" list.
  const now = new Date();
  const readOn = addDaysUtc(dueDate, -4);
  const createdAt = readOn > now ? now : readOn;

  const bill = await ctx.tx.bill.create({
    data: {
      organizationId: ctx.organizationId,
      leaseId: lease.id,
      type,
      amount: breakdown.netDue,
      dueDate,
      billingPeriod: period,
      utilityDetail: toUtilityDetailJson(detail),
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
        amount: breakdown.netDue,
        paidOn: dateOnly(paidOn),
        method: PaymentMethod.CASH,
        createdAt: paidOn,
      },
    });
  }
}

/**
 * One month of the provider's own bill for the whole house.
 *
 * A boarding house gets a single Meralco bill and divides it by the total on
 * the main meter to get the price per kWh, which is then what each room's
 * sub-meter is charged at. Both figures move every month, so they are given
 * per cycle rather than fixed: the rate a landlord recovers in March is not
 * the rate they recover in June, and a fixture where it never moves teaches
 * the wrong thing about the report.
 */
export interface ProviderCycle {
  /** Price per unit off the provider bill, in pesos. */
  rate: number;
  /** The whole property's metered use on that bill. */
  totalConsumption: number;
}

/** The house's handling charge on top of a sub-metered electricity bill. */
const ELECTRICITY_ADMIN_FEE_RATE = 0.05;

export function electricity(
  periodFrom: Date,
  periodTo: Date,
  previousReading: number,
  presentReading: number,
  cycle: ProviderCycle,
): UtilityDetailDTO {
  // Provider total over total consumption, the way a Meralco bill is split
  // across sub-meters. Exercises the derived-rate path of the utility run.
  return Object.assign(new UtilityDetailDTO(), {
    periodFrom: isoDay(periodFrom),
    periodTo: isoDay(periodTo),
    previousReading,
    presentReading,
    multiplier: cycle.rate,
    adminFeeRate: ELECTRICITY_ADMIN_FEE_RATE,
    vatRate: 0,
    whtRate: 0,
    totalBillAmount: Math.round(cycle.rate * cycle.totalConsumption * 100) / 100,
    totalConsumption: cycle.totalConsumption,
  });
}

/** What the house charges per cubic metre, set once and rarely moved. */
export const WATER_RATE_PER_CUBIC_METRE = 35;

export function water(
  periodFrom: Date,
  periodTo: Date,
  previousReading: number,
  presentReading: number,
): UtilityDetailDTO {
  // Flat pesos per cu.m: the direct-rate path, and no handling charge.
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

/**
 * Replays the reminder ladder over one bill exactly as PaymentRemindersService
 * would have: PRE_DUE three days out, DUE on the day, then weekly nudges, each
 * stage once, stopping the moment the calendar catches up with today. Bodies
 * come from the production builder, so what the fixture shows is what the
 * gateway would really have sent.
 */
export async function seedReminderLadder(
  ctx: SeedContext,
  organizationName: string,
  bill: { id: string; type: BillType; amount: number; dueDate: Date },
  tenant: { firstName: string; contactNo: string },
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
    amount: new Prisma.Decimal(bill.amount),
    dueDate: bill.dueDate,
    payments: paidSoFar > 0 ? [{ amount: new Prisma.Decimal(paidSoFar) }] : [],
    lease: { tenant, unit: { unitNo } },
  };

  for (const { stage, at } of stages) {
    if (at > until) break;
    const failed = stage === failStage;
    await ctx.tx.smsLog.create({
      data: {
        organizationId: ctx.organizationId,
        billId: bill.id,
        reminderStage: stage,
        recipient: `63${tenant.contactNo.slice(1)}`,
        body: buildReminderBody(reminderBill, organizationName, at),
        status: failed ? SmsLogStatus.FAILED : SmsLogStatus.SENT,
        providerMessageId: failed ? null : `seed-${bill.id.slice(0, 8)}-${stage}`,
        error: failed ? 'Semaphore HTTP 400' : null,
        createdAt: at,
      },
    });
  }
}
