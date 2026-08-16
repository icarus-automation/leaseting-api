import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { TenantPrismaService } from '../../core/database/tenant-prisma.service';

/** A month of history is what a spend question is actually about. */
const DEFAULT_DAYS = 30;
const MAX_DAYS = 365;
/** Enough to see a pattern in what is going wrong, not a log viewer. */
const RECENT_FAILURES = 20;

export interface UsageTotals {
  calls: number;
  /** Null when every model involved was missing from the price sheet. */
  costUsd: number | null;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  failures: number;
}

export interface UsageBreakdown {
  key: string;
  calls: number;
  costUsd: number | null;
  failures: number;
  /** Median would be better; p50 needs the raw rows, and avg answers the question. */
  avgLatencyMs: number;
}

export interface UsageFailure {
  createdAt: Date;
  role: string;
  model: string;
  outcome: string;
  detail: string | null;
}

export interface UsageDay {
  date: string;
  calls: number;
  costUsd: number | null;
}

export interface KitUsageReport {
  days: number;
  totals: UsageTotals;
  byRole: UsageBreakdown[];
  byModel: UsageBreakdown[];
  daily: UsageDay[];
  recentFailures: UsageFailure[];
  /** True when at least one call ran on a model with no price on file. */
  hasUnpricedCalls: boolean;
}

/**
 * What Kit has cost and how often it has failed.
 *
 * Reads kit_ai_calls, which every model call writes to. The point is not
 * accounting to the cent — cost is estimated from a hand-kept price sheet — but
 * answering two questions that were previously unanswerable: is a model change
 * making things worse, and is Kit quietly failing for someone.
 */
@Injectable()
export class KitUsageService {
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  async getReport(requestedDays?: number): Promise<KitUsageReport> {
    const days = clampDays(requestedDays);
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const client = this.tenantPrisma.client;
    const where = { createdAt: { gte: since } };

    const [rows, failures] = await Promise.all([
      client.kitAiCall.findMany({
        where,
        select: {
          role: true,
          model: true,
          provider: true,
          outcome: true,
          costUsd: true,
          inputTokens: true,
          outputTokens: true,
          cachedTokens: true,
          latencyMs: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
      }),
      client.kitAiCall.findMany({
        where: { ...where, outcome: { not: 'ok' } },
        orderBy: { createdAt: 'desc' },
        take: RECENT_FAILURES,
        select: { createdAt: true, role: true, model: true, outcome: true, detail: true },
      }),
    ]);

    return {
      days,
      totals: totalsOf(rows),
      byRole: groupBy(rows, (row) => row.role),
      byModel: groupBy(rows, (row) => `${row.provider}:${row.model}`),
      daily: daily(rows),
      recentFailures: failures,
      hasUnpricedCalls: rows.some((row) => row.costUsd === null),
    };
  }
}

type Row = {
  role: string;
  model: string;
  provider: string;
  outcome: string;
  costUsd: Prisma.Decimal | null;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  latencyMs: number;
  createdAt: Date;
};

function clampDays(value: number | undefined): number {
  if (!value || !Number.isFinite(value)) return DEFAULT_DAYS;
  return Math.min(Math.max(Math.trunc(value), 1), MAX_DAYS);
}

/**
 * Sums cost across rows, keeping "we never knew the price" distinct from zero.
 *
 * A run of unpriced calls summing to 0 would read as free, which is the one
 * reading guaranteed to be wrong.
 */
function sumCost(rows: Row[]): number | null {
  const priced = rows.filter((row) => row.costUsd !== null);
  if (priced.length === 0) return null;
  const total = priced.reduce((sum, row) => sum + Number(row.costUsd), 0);
  return Math.round(total * 1e6) / 1e6;
}

function totalsOf(rows: Row[]): UsageTotals {
  return {
    calls: rows.length,
    costUsd: sumCost(rows),
    inputTokens: rows.reduce((sum, row) => sum + row.inputTokens, 0),
    outputTokens: rows.reduce((sum, row) => sum + row.outputTokens, 0),
    cachedTokens: rows.reduce((sum, row) => sum + row.cachedTokens, 0),
    failures: rows.filter((row) => row.outcome !== 'ok').length,
  };
}

function groupBy(rows: Row[], key: (row: Row) => string): UsageBreakdown[] {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const bucket = groups.get(key(row));
    if (bucket) bucket.push(row);
    else groups.set(key(row), [row]);
  }

  return [...groups.entries()]
    .map(([name, group]) => ({
      key: name,
      calls: group.length,
      costUsd: sumCost(group),
      failures: group.filter((row) => row.outcome !== 'ok').length,
      avgLatencyMs: Math.round(
        group.reduce((sum, row) => sum + row.latencyMs, 0) / Math.max(group.length, 1),
      ),
    }))
    .sort((a, b) => b.calls - a.calls);
}

/** Oldest first, so the series reads left to right on a chart. */
function daily(rows: Row[]): UsageDay[] {
  const byDay = new Map<string, Row[]>();
  for (const row of rows) {
    const date = row.createdAt.toISOString().slice(0, 10);
    const bucket = byDay.get(date);
    if (bucket) bucket.push(row);
    else byDay.set(date, [row]);
  }

  return [...byDay.entries()]
    .map(([date, group]) => ({ date, calls: group.length, costUsd: sumCost(group) }))
    .sort((a, b) => a.date.localeCompare(b.date));
}
