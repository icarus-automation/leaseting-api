import { Prisma, SmsLogOrigin, SmsLogStatus } from '@prisma/client';

import { daysBetweenUtc } from '../../common/utils/date.util';
import { toDateOnly } from './report-format.util';

/**
 * Delinquency: who is habitually late, and what has already been said to them.
 *
 * Aging answers "how much is owed". This answers "who is the problem, and have
 * we done anything about it yet" — the two questions a manager actually has
 * before picking up the phone. Lateness is measured from settled history so it
 * describes behaviour rather than a single bad month, and every reminder the
 * ladder has ever fired is reported next to it so nobody gets chased twice or
 * chased never.
 */

/** Three or more late bills in the window stops being bad luck. */
const CHRONIC_LATE_THRESHOLD = 3;
/** Six, or two months past due, is a different conversation. */
const CRITICAL_LATE_THRESHOLD = 6;
const CRITICAL_DAYS_OVERDUE = 60;
/** One late bill is a slip; the list starts at two, or at anything open. */
const MIN_LATE_TO_LIST = 2;

/**
 * How long after a text a payment still counts as answering it. A week matches
 * the ladder's own cadence, so each stage is judged over the interval it owns
 * before the next one fires.
 */
export const REMINDER_ATTRIBUTION_DAYS = 7;

export type DelinquencyTier = 'watch' | 'chronic' | 'critical';

/** A bill that has reached its due date within the look-back window. */
export interface DelinquencyBill {
  billId: string;
  tenantId: string;
  tenantName: string;
  contactNo: string;
  unitLabel: string;
  billLabel: string;
  dueDate: Date;
  amount: Prisma.Decimal;
  payments: { amount: Prisma.Decimal; paidOn: Date }[];
}

/** One delivery attempt from the reminder ladder. */
export interface ReminderLog {
  id: string;
  billId: string | null;
  tenantId: string | null;
  stage: string;
  status: SmsLogStatus;
  origin: SmsLogOrigin;
  sentAt: Date;
  billLabel: string;
}

export interface ReminderEntry {
  id: string;
  /** yyyy-MM-dd. */
  sentAt: string;
  stage: string;
  stageLabel: string;
  status: SmsLogStatus;
  origin: SmsLogOrigin;
  billId: string | null;
  billLabel: string;
}

export interface DelinquencyTenant {
  tenantId: string;
  tenantName: string;
  contactNo: string;
  units: string[];
  tier: DelinquencyTier;

  /** Bills past their due date in the window — the denominator for the rest. */
  billsConsidered: number;
  /** Settled late, plus everything still open past due. */
  lateCount: number;
  onTimeCount: number;
  /**
   * Averaged over settled-late bills only. An open bill has no final lateness
   * yet, and counting its running total would flatter nobody honestly.
   */
  avgDaysLate: number | null;
  maxDaysLate: number;

  openOverdueCount: number;
  openOverdueAmount: string;
  oldestDaysOverdue: number;
  /** Oldest open overdue bill — what the Send reminder action targets. */
  chaseBillId: string | null;

  reminders: ReminderEntry[];
  remindersSent: number;
  lastReminderAt: string | null;
  lastReminderStage: string | null;
}

export interface ReminderStageStat {
  stage: string;
  stageLabel: string;
  sent: number;
  /** Sends followed by a payment on that bill inside the attribution window. */
  converted: number;
  /** 0–100, one decimal. */
  rate: number;
}

export interface DelinquencyReport {
  asOf: string;
  windowFrom: string;
  months: number;
  tenants: DelinquencyTenant[];
  effectiveness: ReminderStageStat[];
  effectivenessWindowDays: number;
  totals: {
    tenantCount: number;
    chronicCount: number;
    criticalCount: number;
    openOverdue: string;
    remindersSent: number;
  };
  /** False when the SMS gateway is unconfigured — the send action hides. */
  smsEnabled: boolean;
}

/** "Overdue · week 3" beats "OVERDUE_3" on a page a human reads. */
export function stageLabel(stage: string): string {
  if (stage === 'PRE_DUE') return 'Before due';
  if (stage === 'DUE') return 'On due date';
  if (stage === 'MANUAL') return 'Manual chase';
  const week = /^OVERDUE_(\d+)$/.exec(stage)?.[1];
  return week ? `Overdue · week ${week}` : stage;
}

/** Ladder order, so stages always chart left to right as they actually fire. */
export function stageRank(stage: string): number {
  if (stage === 'PRE_DUE') return 0;
  if (stage === 'DUE') return 1;
  const week = /^OVERDUE_(\d+)$/.exec(stage)?.[1];
  return week ? 1 + Number(week) : Number.MAX_SAFE_INTEGER;
}

/**
 * Per-tenant delinquency profiles, worst first.
 *
 * A tenant earns a place by owing something overdue today or by having been
 * late at least twice in the window; one slip is not a pattern, and a report
 * that lists everyone is a report nobody reads.
 */
export function buildProfiles(
  bills: DelinquencyBill[],
  logs: ReminderLog[],
  asOf: Date,
): DelinquencyTenant[] {
  const remindersByTenant = groupRemindersByTenant(logs);
  const byTenant = new Map<string, DelinquencyBill[]>();
  for (const bill of bills) {
    byTenant.set(bill.tenantId, [...(byTenant.get(bill.tenantId) ?? []), bill]);
  }

  const profiles: DelinquencyTenant[] = [];
  for (const [tenantId, tenantBills] of byTenant) {
    const profile = profileOf(tenantId, tenantBills, remindersByTenant.get(tenantId) ?? [], asOf);
    if (profile) profiles.push(profile);
  }

  return profiles.sort(compareProfiles);
}

function profileOf(
  tenantId: string,
  bills: DelinquencyBill[],
  reminders: ReminderEntry[],
  asOf: Date,
): DelinquencyTenant | null {
  const identity = bills[0];
  let onTimeCount = 0;
  let lateCount = 0;
  let openOverdueCount = 0;
  let openOverdue = new Prisma.Decimal(0);
  let oldestDaysOverdue = 0;
  let maxDaysLate = 0;
  let chaseBillId: string | null = null;
  const settledLateDays: number[] = [];
  const units = new Set<string>();

  for (const bill of bills) {
    units.add(bill.unitLabel);
    const paid = bill.payments.reduce((sum, payment) => sum.plus(payment.amount), new Prisma.Decimal(0));
    const balance = bill.amount.minus(paid);

    if (balance.greaterThan(0)) {
      const daysOverdue = daysBetweenUtc(bill.dueDate, asOf);
      // The caller only supplies bills already past due, but stay defensive:
      // a not-yet-due bill is neither late nor overdue exposure.
      if (daysOverdue <= 0) continue;
      lateCount += 1;
      openOverdueCount += 1;
      openOverdue = openOverdue.plus(balance);
      if (daysOverdue > oldestDaysOverdue) {
        oldestDaysOverdue = daysOverdue;
        chaseBillId = bill.billId;
      }
      continue;
    }

    const settledOn = bill.payments.reduce<Date | null>(
      (latest, payment) => (latest === null || payment.paidOn > latest ? payment.paidOn : latest),
      null,
    );
    // Fully covered with no payment rows should not happen; skip rather than
    // credit an on-time settlement we cannot date.
    if (!settledOn) continue;

    const daysLate = daysBetweenUtc(bill.dueDate, settledOn);
    if (daysLate > 0) {
      lateCount += 1;
      settledLateDays.push(daysLate);
      maxDaysLate = Math.max(maxDaysLate, daysLate);
    } else {
      onTimeCount += 1;
    }
  }

  // Reminders are fetched against these same bills, so a tenant can never
  // reach here without one to take their name from.
  if (!identity) return null;
  if (openOverdueCount === 0 && lateCount < MIN_LATE_TO_LIST) return null;

  const last = reminders.at(-1) ?? null;

  return {
    tenantId,
    tenantName: identity.tenantName,
    contactNo: identity.contactNo,
    units: [...units].sort((a, b) => a.localeCompare(b)),
    tier: tierOf(lateCount, oldestDaysOverdue, openOverdueCount),
    billsConsidered: onTimeCount + lateCount,
    lateCount,
    onTimeCount,
    avgDaysLate: settledLateDays.length === 0 ? null : round1(mean(settledLateDays)),
    maxDaysLate,
    openOverdueCount,
    openOverdueAmount: openOverdue.toFixed(2),
    oldestDaysOverdue,
    chaseBillId,
    reminders,
    remindersSent: reminders.filter((entry) => entry.status === SmsLogStatus.SENT).length,
    lastReminderAt: last?.sentAt ?? null,
    lastReminderStage: last?.stageLabel ?? null,
  };
}

/**
 * Severity, from the two things that actually change what you do: how long the
 * oldest debt has sat, and how often this has happened before.
 */
function tierOf(lateCount: number, oldestDaysOverdue: number, openOverdueCount: number): DelinquencyTier {
  if (openOverdueCount > 0 && (oldestDaysOverdue >= CRITICAL_DAYS_OVERDUE || lateCount >= CRITICAL_LATE_THRESHOLD)) {
    return 'critical';
  }
  if (lateCount >= CHRONIC_LATE_THRESHOLD) return 'chronic';
  return 'watch';
}

const TIER_ORDER: Record<DelinquencyTier, number> = { critical: 0, chronic: 1, watch: 2 };

function compareProfiles(a: DelinquencyTenant, b: DelinquencyTenant): number {
  if (a.tier !== b.tier) return TIER_ORDER[a.tier] - TIER_ORDER[b.tier];
  const byExposure = Number(b.openOverdueAmount) - Number(a.openOverdueAmount);
  if (byExposure !== 0) return byExposure;
  if (a.lateCount !== b.lateCount) return b.lateCount - a.lateCount;
  return a.tenantName.localeCompare(b.tenantName);
}

function groupRemindersByTenant(logs: ReminderLog[]): Map<string, ReminderEntry[]> {
  const byTenant = new Map<string, ReminderEntry[]>();
  for (const log of logs) {
    if (!log.tenantId) continue;
    const entry: ReminderEntry = {
      id: log.id,
      sentAt: toDateOnly(log.sentAt),
      stage: log.stage,
      stageLabel: stageLabel(log.stage),
      status: log.status,
      origin: log.origin,
      billId: log.billId,
      billLabel: log.billLabel,
    };
    byTenant.set(log.tenantId, [...(byTenant.get(log.tenantId) ?? []), entry]);
  }

  for (const entries of byTenant.values()) {
    entries.sort((a, b) => (a.sentAt === b.sentAt ? a.id.localeCompare(b.id) : a.sentAt.localeCompare(b.sentAt)));
  }
  return byTenant;
}

/**
 * Which ladder stages actually produce money, by last-touch attribution.
 *
 * A payment is credited to the most recent reminder sent on that bill within
 * the attribution window, and each reminder can be credited at most once. Only
 * delivered sends are counted — a text that never left the building cannot
 * take credit for a payment that followed it.
 *
 * Read it as a signal, not a proof: a tenant paying rent they always intended
 * to pay will still credit whichever text happened to land first.
 */
export function buildEffectiveness(bills: DelinquencyBill[], logs: ReminderLog[]): ReminderStageStat[] {
  const sentByBill = new Map<string, ReminderLog[]>();
  for (const log of logs) {
    if (!log.billId || log.status !== SmsLogStatus.SENT) continue;
    sentByBill.set(log.billId, [...(sentByBill.get(log.billId) ?? []), log]);
  }

  const credited = new Set<string>();
  for (const bill of bills) {
    const sent = (sentByBill.get(bill.billId) ?? []).sort((a, b) => a.sentAt.getTime() - b.sentAt.getTime());
    if (sent.length === 0) continue;

    const payments = [...bill.payments].sort((a, b) => a.paidOn.getTime() - b.paidOn.getTime());
    for (const payment of payments) {
      const answered = lastReminderBefore(sent, payment.paidOn, credited);
      if (answered) credited.add(answered.id);
    }
  }

  const stats = new Map<string, { sent: number; converted: number }>();
  for (const log of logs) {
    if (log.status !== SmsLogStatus.SENT) continue;
    const stat = stats.get(log.stage) ?? { sent: 0, converted: 0 };
    stat.sent += 1;
    if (credited.has(log.id)) stat.converted += 1;
    stats.set(log.stage, stat);
  }

  return [...stats.entries()]
    .map(([stage, stat]) => ({
      stage,
      stageLabel: stageLabel(stage),
      sent: stat.sent,
      converted: stat.converted,
      rate: stat.sent === 0 ? 0 : round1((stat.converted / stat.sent) * 100),
    }))
    .sort((a, b) => stageRank(a.stage) - stageRank(b.stage));
}

/** Newest uncredited reminder that preceded the payment inside the window. */
function lastReminderBefore(
  sent: ReminderLog[],
  paidOn: Date,
  credited: ReadonlySet<string>,
): ReminderLog | null {
  for (let i = sent.length - 1; i >= 0; i -= 1) {
    const log = sent[i];
    if (credited.has(log.id)) continue;
    const gap = daysBetweenUtc(dateOnly(log.sentAt), paidOn);
    if (gap < 0) continue;
    if (gap <= REMINDER_ATTRIBUTION_DAYS) return log;
    // Older still: everything before this is further away, so stop.
    return null;
  }
  return null;
}

/** SmsLog.createdAt is a timestamp; payments are date-only. Compare as dates. */
function dateOnly(timestamp: Date): Date {
  return new Date(toDateOnly(timestamp));
}

function mean(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}
