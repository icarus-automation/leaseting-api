import { createHash } from 'node:crypto';

import type {
  AttentionCounts,
  AttentionFacts,
  AttentionKind,
  AttentionLink,
  PropertyAttention,
} from '../attention/attention.types';

/** An item as the brief shows it: the query's record plus one sentence of why. */
export interface BriefItem {
  key: string;
  kind: AttentionKind;
  title: string;
  why: string;
  link: AttentionLink;
  facts: AttentionFacts;
}

export interface BriefOverflow {
  kind: AttentionKind;
  count: number;
  label: string;
}

/** Something an earlier brief listed that no longer needs attention, and what became of it. */
export interface ResolvedItem {
  key: string;
  kind: AttentionKind;
  title: string;
  outcome: string;
  link: AttentionLink;
}

/** What `MorningBrief.content` holds. */
export interface MorningBriefContent {
  propertyName: string;
  counts: AttentionCounts;
  items: BriefItem[];
  overflow: BriefOverflow[];
  resolved: ResolvedItem[];
}

/** The most resolved items a brief keeps. */
export const MAX_RESOLVED = 8;

/**
 * Ages that only grow with the clock (how long a work order or a payment has
 * waited) are left out, so a brief is written again when a record changes,
 * not every time a day ticks over on one.
 */
function stableFacts(facts: AttentionFacts): Record<string, unknown> {
  switch (facts.kind) {
    case 'work_order': {
      const { days: _days, ...rest } = facts;
      return rest;
    }
    case 'payment_review': {
      const { daysWaiting: _daysWaiting, ...rest } = facts;
      return rest;
    }
    case 'bill_cancelled': {
      const { daysAgo: _daysAgo, ...rest } = facts;
      return rest;
    }
    default:
      return facts;
  }
}

/** Hash of every fact the brief states. Equal hashes mean the brief is still true. */
export function attentionFingerprint(attention: PropertyAttention): string {
  const payload = {
    propertyName: attention.propertyName,
    date: attention.date,
    counts: attention.counts,
    items: attention.items.map((item) => [item.key, item.title, stableFacts(item.facts)]),
    overflow: attention.overflow,
  };
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

/** Reads stored content back, tolerating rows written before a field existed. */
export function readContent(value: unknown): MorningBriefContent {
  const content = (value ?? {}) as Partial<MorningBriefContent>;
  return {
    propertyName: typeof content.propertyName === 'string' ? content.propertyName : '',
    counts: content.counts as AttentionCounts,
    items: Array.isArray(content.items) ? content.items : [],
    overflow: Array.isArray(content.overflow) ? content.overflow : [],
    resolved: Array.isArray(content.resolved) ? content.resolved : [],
  };
}

/**
 * What left the list since `previous`: its items the query no longer returns.
 * Rewriting today's brief also keeps what it had already marked resolved,
 * unless the item is back on the list.
 */
export function departedItems(
  previous: { content: MorningBriefContent; sameDay: boolean } | null,
  currentKeys: ReadonlySet<string>,
): Omit<ResolvedItem, 'outcome'>[] {
  if (!previous) return [];
  const candidates = [...previous.content.items, ...(previous.sameDay ? previous.content.resolved : [])];
  const departed = new Map<string, Omit<ResolvedItem, 'outcome'>>();
  for (const item of candidates) {
    if (currentKeys.has(item.key) || departed.has(item.key)) continue;
    // A cancellation is news, not a task: it ages off the list instead of being resolved.
    if (item.kind === 'bill_cancelled') continue;
    departed.set(item.key, { key: item.key, kind: item.kind, title: item.title, link: item.link });
  }
  return [...departed.values()].slice(0, MAX_RESOLVED);
}
