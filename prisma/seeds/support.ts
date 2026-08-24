import { BillStatus, BillType, PaymentMethod, Prisma, SmsLogStatus } from '@prisma/client';
import { addDays, subDays } from 'date-fns';

import { rentDueDate } from '../../src/modules/bills/billing-period.util';
import { ReminderBill, buildReminderBody } from '../../src/modules/bills/payment-reminders.service';
import { UtilityDetailDTO } from '../../src/modules/bills/dto/utility-detail.dto';
import {
  computeUtilityBreakdown,
  toUtilityDetailJson,
} from '../../src/modules/bills/utility-detail.util';
import { DEFAULT_CHARGE_ITEMS } from '../../src/modules/charge-items/charge-item.defaults';
import { DEFAULT_PROPERTY_TYPE_NAMES } from '../../src/modules/property-types/property-type.defaults';

/**
 * Fixture machinery shared by the demo seed (prisma/seeds/demo.ts) and the
 * production one (prisma/seeds/prod-data.ts).
 *
 * Bills, payments and reminder texts are built through the same utilities the
 * app itself uses — `rentDueDate`, `computeUtilityBreakdown`,
 * `buildReminderBody` — so seeded figures reconcile against the UI rather than
 * merely looking plausible.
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
  return new Date(Date.UTC(date.getFullYear(), date.getMonth(), 1));
}

/**
 * Sets the RLS org context on the transaction's connection.
 *
 * Required before the first write: every table this file touches is FORCE ROW
 * LEVEL SECURITY, so in production — where the app connects as a non-superuser
 * role — an insert without `app.current_org_id` fails the WITH CHECK policy
 * outright. Locally the superuser bypasses RLS and this is a no-op, which is
 * exactly why it is easy to forget.
 */
export async function useOrganizationContext(ctx: SeedContext): Promise<void> {
  await ctx.tx.$executeRaw`SELECT set_config('app.current_org_id', ${ctx.organizationId}, true)`;
}

/**
 * Ratio every floor plan is framed to at upload — mirrors FLOOR_PLAN_ASPECT in
 * the app (src/app/modules/properties/floor-plan.constants.ts).
 */
export const PLAN_ASPECT = 16 / 9;

/** prisma/assets/sample-floor.png — the drawing both seeds' outlines were traced on. */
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
 * Neither seed writes a plan image — the real one is uploaded through the app —
 * so this holds only if that upload is the same drawing fitted (padded left and
 * right) to 16:9. A tighter crop, or a different drawing, means re-mapping the
 * units in the app, which is the authority on its own geometry anyway.
 */
export function planX(x: number): number {
  return TRACED_OFFSET_X + x * TRACED_SCALE_X;
}

/**
 * The itemised breakdown a lease written through the onboarding wizard carries.
 * Seeded leases get a single "Monthly Rent" line so `rentCharges` is never the
 * odd one out — the unit panel and statements read the same shape everywhere.
 */
export function singleRentCharge(monthlyRent: number): { name: string; billType: BillType; amount: number }[] {
  return [{ name: 'Monthly Rent', billType: BillType.RENT, amount: monthlyRent }];
}

/** Creates the org's starter charge catalogue once. Safe to call repeatedly. */
export async function ensureChargeItems(tx: Tx, organizationId: string, createdAt: Date): Promise<void> {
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

export interface RentLease {
  id: string;
  dueDay: number;
  startDate: Date;
  endDate: Date;
}

export interface RentBillOptions {
  /** Left unpaid when omitted — that is what makes a bill overdue or due-soon. */
  paidOn?: Date;
  method?: PaymentMethod;
  referenceNo?: string;
  /** Part payment: records this much and leaves the bill open. */
  partialAmount?: number;
}

/**
 * One month of rent, optionally settled. Carries billingPeriod so the nightly
 * RentBillingService recognises the month as already billed and leaves it
 * alone — without that every gap month gets backfilled as unpaid on the next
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
  // Rent appears a week ahead of its due date, matching the generation lead —
  // but never after the payment that settled it, which would read as a receipt
  // predating its own bill, and never after today, which would date a row into
  // the future and drop it out of every "as of now" list it belongs in.
  const now = new Date();
  const generatedAt = subDays(dueDate, 7);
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
 * 'auto' settles the month if its due date has passed and leaves it open if it
 * hasn't, so the same fixture reads correctly whatever day it is run on.
 * Anything else is a state the fixture deliberately wants.
 */
/**
 * What happened to one month's rent.
 *
 * `auto` settles it on the due date once that date has passed; `unpaid` leaves
 * it open; `{ partial }` records part of it. `{ lateBy }` settles it that many
 * days after the due date — negative for an early payer — which is what lets
 * the seed lay down a payment *pattern* rather than a single state, and so
 * makes the delinquency bands demonstrable on a fresh install.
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
 */
export const DEMO_RENT_PATTERNS = {
  /** 101 Juan — always a day or three early. Reads as Stable. */
  stable: [-3, -2, -3, -1, -2, -3, -2],
  /**
   * 105 Mark — every month paid, each one later than the last.
   *
   * Invisible to an arrears report by construction: nothing here is ever
   * overdue at the point it settles. The badge is earned by the slope alone.
   */
  drift: [0, 2, 5, 9, 14, 19, 24],
  /** 102 Maria — slipping, then two months missed outright. */
  highRisk: [1, 2, 5, 8, 13, 19],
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
      const paidOn = addDays(dueDate, state.lateBy);
      // A payment dated in the future is not a payment. The month whose rent
      // has been raised but not yet reached its due date falls through to
      // `unpaid`, which is the true state of every ledger mid-month.
      if (paidOn <= today) {
        await billRent(ctx, lease, period, amount, { paidOn: dateOnly(paidOn), ...payment });
      } else {
        await billRent(ctx, lease, period, amount);
      }
    } else if (typeof state === 'object') {
      await billRent(ctx, lease, period, amount, {
        partialAmount: state.partial,
        paidOn: subDays(today, 3),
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
      createdAt: subDays(dueDate, 4),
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

export function electricity(
  periodFrom: Date,
  periodTo: Date,
  previousReading: number,
  presentReading: number,
): UtilityDetailDTO {
  // Provider-total ÷ total-consumption rate, the way a Meralco bill is split
  // across sub-meters. Exercises the derived-rate path of the utility run.
  return Object.assign(new UtilityDetailDTO(), {
    periodFrom: dateOnly(periodFrom).toISOString().slice(0, 10),
    periodTo: dateOnly(periodTo).toISOString().slice(0, 10),
    previousReading,
    presentReading,
    multiplier: 14.9194,
    adminFeeRate: 0.05,
    vatRate: 0,
    whtRate: 0,
    totalBillAmount: 18500,
    totalConsumption: 1240,
  });
}

export function water(
  periodFrom: Date,
  periodTo: Date,
  previousReading: number,
  presentReading: number,
): UtilityDetailDTO {
  // Flat ₱/cu.m — the direct-rate path, and no admin fee.
  return Object.assign(new UtilityDetailDTO(), {
    periodFrom: dateOnly(periodFrom).toISOString().slice(0, 10),
    periodTo: dateOnly(periodTo).toISOString().slice(0, 10),
    previousReading,
    presentReading,
    multiplier: 35,
    adminFeeRate: 0,
    vatRate: 0,
    whtRate: 0,
  });
}

/**
 * Replays the reminder ladder over one bill exactly as PaymentRemindersService
 * would have: PRE_DUE three days out, DUE on the day, then weekly nudges — each
 * stage once, stopping the moment the bill is settled or the calendar catches
 * up with today. Bodies come from the production builder, so what the fixture
 * shows is what the gateway would really have sent.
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
    { stage: 'PRE_DUE', at: subDays(bill.dueDate, 3) },
    { stage: 'DUE', at: bill.dueDate },
    ...Array.from({ length: 12 }, (_, index) => ({
      stage: `OVERDUE_${index + 1}`,
      at: addDays(bill.dueDate, 7 * (index + 1)),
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
