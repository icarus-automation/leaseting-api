import { PaymentMethod, Prisma } from '@prisma/client';

import { manilaDateOnly } from '../../common/utils/date.util';
import { PassBillReviewReason } from '../parking-passes/parking-pass.util';
import { paymentMethodLabel } from './report-format.util';

const ZERO = new Prisma.Decimal(0);
const DAY_MS = 24 * 60 * 60 * 1000;

/** How many days ahead "expiring" looks when the caller does not say. */
export const DEFAULT_EXPIRING_WITHIN_DAYS = 7;

export interface PassResident {
  id: string;
  name: string;
  unitNo: string;
}

// ---------------------------------------------------------------- Active passes

export type ActivePassState = 'active' | 'expiring' | 'lapsed';

export interface OpenPass {
  id: string;
  plateDisplay: string;
  vehicleTypeName: string;
  holderName: string;
  holderContact: string | null;
  propertyId: string;
  propertyName: string;
  paidUntil: Date;
  graceDays: number;
  autoRenew: boolean;
  leaseId: string | null;
  ownershipId: string | null;
  resident: PassResident | null;
}

export interface ActivePassRow {
  passId: string;
  plateDisplay: string;
  vehicleTypeName: string;
  holderName: string;
  holderContact: string | null;
  propertyId: string;
  propertyName: string;
  paidUntil: string;
  /** The last day the pass still lets the car in: paid-through date plus grace days. */
  coveredThrough: string;
  /** Days from today to `coveredThrough`. Negative once the pass has lapsed. */
  daysLeft: number;
  state: ActivePassState;
  autoRenew: boolean;
  leaseId: string | null;
  ownershipId: string | null;
  resident: PassResident | null;
}

export interface ActivePassesReport {
  asOf: string;
  withinDays: number;
  totals: { passes: number; active: number; expiring: number; lapsed: number };
  rows: ActivePassRow[];
}

/** Open passes only: an ended pass is history. Lapsed first, oldest lapse at the top. */
export function buildActivePassesReport(passes: OpenPass[], today: Date, withinDays: number): ActivePassesReport {
  const rows = passes.map((pass) => toActivePassRow(pass, today, withinDays)).sort(
    (a, b) => a.daysLeft - b.daysLeft || a.plateDisplay.localeCompare(b.plateDisplay),
  );
  return {
    asOf: toDay(today),
    withinDays,
    totals: {
      passes: rows.length,
      active: rows.filter((row) => row.state === 'active').length,
      expiring: rows.filter((row) => row.state === 'expiring').length,
      lapsed: rows.filter((row) => row.state === 'lapsed').length,
    },
    rows,
  };
}

function toActivePassRow(pass: OpenPass, today: Date, withinDays: number): ActivePassRow {
  const coveredThrough = new Date(pass.paidUntil.getTime() + pass.graceDays * DAY_MS);
  const daysLeft = Math.round((coveredThrough.getTime() - today.getTime()) / DAY_MS);
  return {
    passId: pass.id,
    plateDisplay: pass.plateDisplay,
    vehicleTypeName: pass.vehicleTypeName,
    holderName: pass.holderName,
    holderContact: pass.holderContact,
    propertyId: pass.propertyId,
    propertyName: pass.propertyName,
    paidUntil: toDay(pass.paidUntil),
    coveredThrough: toDay(coveredThrough),
    daysLeft,
    state: daysLeft < 0 ? 'lapsed' : daysLeft <= withinDays ? 'expiring' : 'active',
    autoRenew: pass.autoRenew,
    leaseId: pass.leaseId,
    ownershipId: pass.ownershipId,
    resident: pass.resident,
  };
}

// ---------------------------------------------------------------- Pass payments and refunds

export type PassPaymentSource = 'terminal' | 'office' | 'bill';

export interface PassMoneyEntry {
  id: string;
  kind: 'payment' | 'refund';
  at: Date;
  /** When it was entered. On a later day than `at` for a backdated payment. */
  recordedAt: Date;
  /** Positive for a payment, the refunded amount (positive) for a refund. */
  amount: Prisma.Decimal;
  method: PaymentMethod;
  destinationName: string | null;
  source: PassPaymentSource;
  paymentId: string;
  billId: string | null;
  passId: string;
  plateDisplay: string;
  holderName: string;
  vehicleTypeName: string;
  propertyId: string;
  propertyName: string;
  periodStart: Date;
  periodEnd: Date;
  /** Who took the payment, or who made the refund. */
  takerId: string;
  takerName: string;
  reason: string | null;
}

export type PassPaymentGrouping = 'day' | 'month' | 'property' | 'method' | 'taker';

export interface PassPaymentGroupRow {
  key: string;
  label: string;
  payments: number;
  collected: string;
  refunds: number;
  refunded: string;
  net: string;
}

export interface PassPaymentRow {
  id: string;
  kind: 'payment' | 'refund';
  at: Date;
  day: string;
  recordedAt: Date;
  /** Signed: a refund is negative. */
  amount: string;
  method: PaymentMethod;
  methodLabel: string;
  destinationName: string | null;
  source: PassPaymentSource;
  paymentId: string;
  billId: string | null;
  passId: string;
  plateDisplay: string;
  holderName: string;
  vehicleTypeName: string;
  propertyId: string;
  propertyName: string;
  periodStart: string;
  periodEnd: string;
  takerId: string;
  takerName: string;
  reason: string | null;
}

export interface PassMoneyTotals {
  payments: number;
  collected: string;
  refunds: number;
  refunded: string;
  net: string;
}

export interface ParkingPassPaymentsReport {
  from: string;
  to: string;
  totals: PassMoneyTotals;
  breakdowns: Record<PassPaymentGrouping, PassPaymentGroupRow[]>;
  rows: PassPaymentRow[];
}

export function passPaymentSource(payment: { billId: string | null; shiftId: string | null }): PassPaymentSource {
  if (payment.billId) return 'bill';
  return payment.shiftId ? 'terminal' : 'office';
}

export function buildParkingPassPaymentsReport(
  entries: PassMoneyEntry[],
  window: { from: string; to: string },
): ParkingPassPaymentsReport {
  return {
    from: window.from,
    to: window.to,
    totals: passMoneyTotals(entries),
    breakdowns: {
      day: groupPassMoney(entries, (entry) => {
        const day = manilaDateOnly(entry.at);
        return { key: day, label: day };
      }, 'key'),
      month: groupPassMoney(entries, (entry) => {
        const month = manilaDateOnly(entry.at).slice(0, 7);
        return { key: month, label: month };
      }, 'key'),
      property: groupPassMoney(entries, (entry) => ({ key: entry.propertyId, label: entry.propertyName }), 'net'),
      method: groupPassMoney(entries, (entry) => ({ key: entry.method, label: paymentMethodLabel(entry.method) }), 'net'),
      taker: groupPassMoney(entries, (entry) => ({ key: entry.takerId, label: entry.takerName }), 'net'),
    },
    rows: entries
      .map(toPassPaymentRow)
      .sort((a, b) => b.at.getTime() - a.at.getTime() || a.plateDisplay.localeCompare(b.plateDisplay)),
  };
}

export function passMoneyTotals(entries: PassMoneyEntry[]): PassMoneyTotals {
  const payments = entries.filter((entry) => entry.kind === 'payment');
  const refunds = entries.filter((entry) => entry.kind === 'refund');
  return passMoneyNet(
    { count: payments.length, amount: sumAmounts(payments) },
    { count: refunds.length, amount: sumAmounts(refunds) },
  );
}

interface PassMoneySum {
  count: number;
  amount: Prisma.Decimal;
}

/** Payments beside refunds, and what is left of them. */
export function passMoneyNet(payments: PassMoneySum, refunds: PassMoneySum): PassMoneyTotals {
  return {
    payments: payments.count,
    collected: payments.amount.toFixed(2),
    refunds: refunds.count,
    refunded: refunds.amount.toFixed(2),
    net: payments.amount.minus(refunds.amount).toFixed(2),
  };
}

function groupPassMoney(
  entries: PassMoneyEntry[],
  keyOf: (entry: PassMoneyEntry) => { key: string; label: string },
  order: 'key' | 'net',
): PassPaymentGroupRow[] {
  const groups = new Map<string, { label: string; entries: PassMoneyEntry[] }>();
  for (const entry of entries) {
    const { key, label } = keyOf(entry);
    const group = groups.get(key) ?? { label, entries: [] };
    group.entries.push(entry);
    groups.set(key, group);
  }
  return [...groups.entries()]
    .map(([key, group]) => ({ key, label: group.label, ...passMoneyTotals(group.entries) }))
    .sort((a, b) =>
      order === 'key' ? a.key.localeCompare(b.key) : Number(b.net) - Number(a.net) || a.label.localeCompare(b.label),
    );
}

function toPassPaymentRow(entry: PassMoneyEntry): PassPaymentRow {
  return {
    id: entry.id,
    kind: entry.kind,
    at: entry.at,
    day: manilaDateOnly(entry.at),
    recordedAt: entry.recordedAt,
    amount: (entry.kind === 'refund' ? entry.amount.negated() : entry.amount).toFixed(2),
    method: entry.method,
    methodLabel: paymentMethodLabel(entry.method),
    destinationName: entry.destinationName,
    source: entry.source,
    paymentId: entry.paymentId,
    billId: entry.billId,
    passId: entry.passId,
    plateDisplay: entry.plateDisplay,
    holderName: entry.holderName,
    vehicleTypeName: entry.vehicleTypeName,
    propertyId: entry.propertyId,
    propertyName: entry.propertyName,
    periodStart: toDay(entry.periodStart),
    periodEnd: toDay(entry.periodEnd),
    takerId: entry.takerId,
    takerName: entry.takerName,
    reason: entry.reason,
  };
}

// ---------------------------------------------------------------- Revenue lines

export type ParkingRevenueLineKey = 'gate-fees' | 'pass-payments' | 'pass-refunds';

export interface ParkingRevenueLine {
  key: ParkingRevenueLineKey;
  label: string;
  count: number;
  /** Signed: pass refunds are negative. */
  amount: string;
}

/** Gate fees, pass payments, and pass refunds side by side, with what they net to. */
export function parkingRevenueLines(
  gate: { exits: number; collected: Prisma.Decimal },
  passMoney: PassMoneyTotals,
): { lines: ParkingRevenueLine[]; net: string } {
  const lines: ParkingRevenueLine[] = [
    { key: 'gate-fees', label: 'Paid exits', count: gate.exits, amount: gate.collected.toFixed(2) },
    { key: 'pass-payments', label: 'Pass payments', count: passMoney.payments, amount: passMoney.collected },
    {
      key: 'pass-refunds',
      label: 'Pass refunds',
      count: passMoney.refunds,
      amount: new Prisma.Decimal(passMoney.refunded).negated().toFixed(2),
    },
  ];
  const net = lines.reduce((sum, line) => sum.plus(line.amount), ZERO);
  return { lines, net: net.toFixed(2) };
}

// ---------------------------------------------------------------- Unpaid pass bills

export interface OpenPassBill {
  id: string;
  amount: Prisma.Decimal;
  paidAmount: Prisma.Decimal;
  /** From `billBalance`: never below zero. */
  balance: Prisma.Decimal;
  dueDate: Date;
  billingPeriod: Date | null;
  leaseId: string | null;
  ownershipId: string | null;
  resident: PassResident;
  propertyId: string;
  propertyName: string;
  passId: string;
  plateDisplay: string;
  vehicleTypeName: string;
  holderName: string;
  paidUntil: Date;
  passValid: boolean;
  passEnded: boolean;
  reviewReason: PassBillReviewReason | null;
}

export interface UnpaidPassBillRow {
  billId: string;
  passId: string;
  plateDisplay: string;
  vehicleTypeName: string;
  holderName: string;
  resident: PassResident;
  leaseId: string | null;
  ownershipId: string | null;
  propertyId: string;
  propertyName: string;
  amount: string;
  paidAmount: string;
  balance: string;
  dueDate: string;
  daysOverdue: number;
  paidUntil: string;
  passValid: boolean;
  passEnded: boolean;
  needsReview: boolean;
  reviewReason: PassBillReviewReason | null;
}

export interface UnpaidPassBillsReport {
  asOf: string;
  totals: {
    bills: number;
    balance: string;
    overdue: number;
    overdueBalance: string;
    passStillValid: number;
    needsReview: number;
  };
  rows: UnpaidPassBillRow[];
}

/** Most overdue first. */
export function buildUnpaidPassBillsReport(bills: OpenPassBill[], today: Date): UnpaidPassBillsReport {
  const rows = bills.map((bill) => toUnpaidPassBillRow(bill, today)).sort(
    (a, b) => b.daysOverdue - a.daysOverdue || a.dueDate.localeCompare(b.dueDate) || a.plateDisplay.localeCompare(b.plateDisplay),
  );
  const overdue = rows.filter((row) => row.daysOverdue > 0);
  const sumBalance = (list: UnpaidPassBillRow[]) =>
    list.reduce((sum, row) => sum.plus(row.balance), ZERO).toFixed(2);
  return {
    asOf: toDay(today),
    totals: {
      bills: rows.length,
      balance: sumBalance(rows),
      overdue: overdue.length,
      overdueBalance: sumBalance(overdue),
      passStillValid: rows.filter((row) => row.passValid).length,
      needsReview: rows.filter((row) => row.needsReview).length,
    },
    rows,
  };
}

function toUnpaidPassBillRow(bill: OpenPassBill, today: Date): UnpaidPassBillRow {
  return {
    billId: bill.id,
    passId: bill.passId,
    plateDisplay: bill.plateDisplay,
    vehicleTypeName: bill.vehicleTypeName,
    holderName: bill.holderName,
    resident: bill.resident,
    leaseId: bill.leaseId,
    ownershipId: bill.ownershipId,
    propertyId: bill.propertyId,
    propertyName: bill.propertyName,
    amount: bill.amount.toFixed(2),
    paidAmount: bill.paidAmount.toFixed(2),
    balance: bill.balance.toFixed(2),
    dueDate: toDay(bill.dueDate),
    daysOverdue: Math.max(0, Math.round((today.getTime() - bill.dueDate.getTime()) / DAY_MS)),
    paidUntil: toDay(bill.paidUntil),
    passValid: bill.passValid,
    passEnded: bill.passEnded,
    needsReview: bill.reviewReason !== null,
    reviewReason: bill.reviewReason,
  };
}

function sumAmounts(entries: PassMoneyEntry[]): Prisma.Decimal {
  return entries.reduce((sum, entry) => sum.plus(entry.amount), ZERO);
}

function toDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}
