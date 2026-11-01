import { Prisma, SmsLogOrigin, SmsLogStatus } from '@prisma/client';

import { daysBetweenUtc } from '../../common/utils/date.util';
import { toDateOnly } from './report-format.util';

const CHRONIC_LATE_THRESHOLD = 3;
const CRITICAL_LATE_THRESHOLD = 6;
const CRITICAL_DAYS_OVERDUE = 60;
const MIN_LATE_TO_LIST = 2;

export const REMINDER_ATTRIBUTION_DAYS = 7;

export type DelinquencyTier = 'watch' | 'chronic' | 'critical';

export interface DelinquencyBill {
  billId: string;
  residentId: string;
  residentName: string;
  contactNo: string;
  unitLabel: string;
  billLabel: string;
  dueDate: Date;
  amount: Prisma.Decimal;
  payments: { amount: Prisma.Decimal; paidOn: Date }[];
}

export interface ReminderLog {
  id: string;
  billId: string | null;
  residentId: string | null;
  stage: string;
  status: SmsLogStatus;
  origin: SmsLogOrigin;
  sentAt: Date;
  billLabel: string;
}

export interface ReminderEntry {
  id: string;
  sentAt: string;
  stage: string;
  stageLabel: string;
  status: SmsLogStatus;
  origin: SmsLogOrigin;
  billId: string | null;
  billLabel: string;
}

export interface DelinquencyResident {
  residentId: string;
  residentName: string;
  contactNo: string;
  units: string[];
  tier: DelinquencyTier;

  billsConsidered: number;
  lateCount: number;
  onTimeCount: number;
  avgDaysLate: number | null;
  maxDaysLate: number;

  openOverdueCount: number;
  openOverdueAmount: string;
  oldestDaysOverdue: number;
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
  converted: number;
  rate: number;
}

export interface DelinquencyReport {
  asOf: string;
  windowFrom: string;
  months: number;
  residents: DelinquencyResident[];
  effectiveness: ReminderStageStat[];
  effectivenessWindowDays: number;
  totals: {
    residentCount: number;
    chronicCount: number;
    criticalCount: number;
    openOverdue: string;
    remindersSent: number;
  };
  smsEnabled: boolean;
}

export function stageLabel(stage: string): string {
  if (stage === 'PRE_DUE') return 'Before due';
  if (stage === 'DUE') return 'On due date';
  if (stage === 'MANUAL') return 'Manual chase';
  const week = /^OVERDUE_(\d+)$/.exec(stage)?.[1];
  return week ? `Overdue · week ${week}` : stage;
}

export function stageRank(stage: string): number {
  if (stage === 'PRE_DUE') return 0;
  if (stage === 'DUE') return 1;
  const week = /^OVERDUE_(\d+)$/.exec(stage)?.[1];
  return week ? 1 + Number(week) : Number.MAX_SAFE_INTEGER;
}

export function buildProfiles(
  bills: DelinquencyBill[],
  logs: ReminderLog[],
  asOf: Date,
): DelinquencyResident[] {
  const remindersByResident = groupRemindersByResident(logs);
  const byResident = new Map<string, DelinquencyBill[]>();
  for (const bill of bills) {
    byResident.set(bill.residentId, [...(byResident.get(bill.residentId) ?? []), bill]);
  }

  const profiles: DelinquencyResident[] = [];
  for (const [residentId, residentBills] of byResident) {
    const profile = profileOf(residentId, residentBills, remindersByResident.get(residentId) ?? [], asOf);
    if (profile) profiles.push(profile);
  }

  return profiles.sort(compareProfiles);
}

function profileOf(
  residentId: string,
  bills: DelinquencyBill[],
  reminders: ReminderEntry[],
  asOf: Date,
): DelinquencyResident | null {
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

  if (!identity) return null;
  if (openOverdueCount === 0 && lateCount < MIN_LATE_TO_LIST) return null;

  const last = reminders.at(-1) ?? null;

  return {
    residentId,
    residentName: identity.residentName,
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

function tierOf(lateCount: number, oldestDaysOverdue: number, openOverdueCount: number): DelinquencyTier {
  if (openOverdueCount > 0 && (oldestDaysOverdue >= CRITICAL_DAYS_OVERDUE || lateCount >= CRITICAL_LATE_THRESHOLD)) {
    return 'critical';
  }
  if (lateCount >= CHRONIC_LATE_THRESHOLD) return 'chronic';
  return 'watch';
}

const TIER_ORDER: Record<DelinquencyTier, number> = { critical: 0, chronic: 1, watch: 2 };

function compareProfiles(a: DelinquencyResident, b: DelinquencyResident): number {
  if (a.tier !== b.tier) return TIER_ORDER[a.tier] - TIER_ORDER[b.tier];
  const byExposure = Number(b.openOverdueAmount) - Number(a.openOverdueAmount);
  if (byExposure !== 0) return byExposure;
  if (a.lateCount !== b.lateCount) return b.lateCount - a.lateCount;
  return a.residentName.localeCompare(b.residentName);
}

function groupRemindersByResident(logs: ReminderLog[]): Map<string, ReminderEntry[]> {
  const byResident = new Map<string, ReminderEntry[]>();
  for (const log of logs) {
    if (!log.residentId) continue;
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
    byResident.set(log.residentId, [...(byResident.get(log.residentId) ?? []), entry]);
  }

  for (const entries of byResident.values()) {
    entries.sort((a, b) => (a.sentAt === b.sentAt ? a.id.localeCompare(b.id) : a.sentAt.localeCompare(b.sentAt)));
  }
  return byResident;
}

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
    return null;
  }
  return null;
}

function dateOnly(timestamp: Date): Date {
  return new Date(toDateOnly(timestamp));
}

function mean(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}
