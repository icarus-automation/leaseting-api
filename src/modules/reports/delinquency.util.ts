import { Prisma, SmsLogOrigin, SmsLogStatus } from '@prisma/client';

import { daysBetweenUtc } from '../../common/utils/date.util';
import { toDateOnly } from './report-format.util';

const CHRONIC_LATE_THRESHOLD = 3;
const CRITICAL_LATE_THRESHOLD = 6;
const CRITICAL_DAYS_OVERDUE = 60;
const MIN_LATE_TO_LIST = 2;

export const REMINDER_ATTRIBUTION_DAYS = 7;

export type DelinquencyTier = 'watch' | 'chronic' | 'critical';

/** How one tenant paid the bills in the window, added up in Postgres by `fetchResidentStandings`. */
export interface ResidentStanding {
  residentId: string;
  residentName: string;
  contactNo: string;
  /** The units their bills were for, in any order. */
  units: string[];
  /** Bills whose last payment came by the due date. */
  onTimeCount: number;
  /** Bills paid in full, but after the due date. */
  settledLateCount: number;
  /** The days late of those bills added up, and the most for one bill. */
  settledLateDays: number;
  maxDaysLate: number;
  /** Bills still owed after their due date. */
  openOverdueCount: number;
  openOverdueAmount: Prisma.Decimal;
  oldestDaysOverdue: number;
  /** The oldest bill still owed. */
  chaseBillId: string | null;
}

/** A bill a reminder went out for, and the day of each payment made on it. */
export interface RemindedBill {
  billId: string;
  paidOn: Date[];
}

export interface ReminderLog {
  id: string;
  billId: string;
  residentId: string;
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

  /** Every reminder in the window, failed ones too. A summary counts them here and leaves `reminders` empty. */
  reminderCount: number;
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

export function buildProfiles(standings: ResidentStanding[], logs: ReminderLog[]): DelinquencyResident[] {
  const remindersByResident = groupRemindersByResident(logs);
  return standings
    .filter(isDelinquent)
    .map((standing) => profileOf(standing, remindersByResident.get(standing.residentId) ?? []))
    .sort(compareProfiles);
}

const lateCountOf = (standing: ResidentStanding): number => standing.settledLateCount + standing.openOverdueCount;

function isDelinquent(standing: ResidentStanding): boolean {
  return standing.openOverdueCount > 0 || lateCountOf(standing) >= MIN_LATE_TO_LIST;
}

function profileOf(standing: ResidentStanding, reminders: ReminderEntry[]): DelinquencyResident {
  const { onTimeCount, settledLateCount, openOverdueCount, oldestDaysOverdue } = standing;
  const lateCount = lateCountOf(standing);
  const last = reminders.at(-1) ?? null;

  return {
    residentId: standing.residentId,
    residentName: standing.residentName,
    contactNo: standing.contactNo,
    units: [...new Set(standing.units)].sort((a, b) => a.localeCompare(b)),
    tier: tierOf(lateCount, oldestDaysOverdue, openOverdueCount),
    billsConsidered: onTimeCount + lateCount,
    lateCount,
    onTimeCount,
    avgDaysLate: settledLateCount === 0 ? null : round1(standing.settledLateDays / settledLateCount),
    maxDaysLate: standing.maxDaysLate,
    openOverdueCount,
    openOverdueAmount: standing.openOverdueAmount.toFixed(2),
    oldestDaysOverdue,
    chaseBillId: standing.chaseBillId,
    reminderCount: reminders.length,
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
    const entries = byResident.get(log.residentId);
    if (entries) entries.push(entry);
    else byResident.set(log.residentId, [entry]);
  }

  for (const entries of byResident.values()) {
    entries.sort((a, b) => (a.sentAt === b.sentAt ? a.id.localeCompare(b.id) : a.sentAt.localeCompare(b.sentAt)));
  }
  return byResident;
}

export function buildEffectiveness(bills: RemindedBill[], logs: ReminderLog[]): ReminderStageStat[] {
  const sentByBill = new Map<string, ReminderLog[]>();
  for (const log of logs) {
    if (log.status !== SmsLogStatus.SENT) continue;
    sentByBill.set(log.billId, [...(sentByBill.get(log.billId) ?? []), log]);
  }

  const credited = new Set<string>();
  for (const bill of bills) {
    const sent = (sentByBill.get(bill.billId) ?? []).sort(compareSent);
    if (sent.length === 0) continue;

    const payments = [...bill.paidOn].sort((a, b) => a.getTime() - b.getTime());
    for (const paidOn of payments) {
      const answered = lastReminderBefore(sent, paidOn, credited);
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
    .sort((a, b) => stageRank(a.stage) - stageRank(b.stage) || a.stage.localeCompare(b.stage));
}

/** Oldest first. Of two sent at the same instant, the one further up the ladder is the later. */
function compareSent(a: ReminderLog, b: ReminderLog): number {
  return (
    a.sentAt.getTime() - b.sentAt.getTime() || stageRank(a.stage) - stageRank(b.stage) || a.id.localeCompare(b.id)
  );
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

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}
