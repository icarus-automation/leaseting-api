import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

import type { PaginationQueryDTO } from '../dto/pagination-query.dto';

/** The most words one search looks at. Later words are ignored, so a pasted paragraph cannot build a huge query. */
export const MAX_SEARCH_TERMS = 5;

const MIN_STEMMED_LENGTH = 4;

/** The distinct words of a search box value, in order. Empty for a blank value. */
export function searchTerms(q: string | undefined): string[] {
  if (!q) return [];
  return [...new Set(q.trim().toLowerCase().split(/\s+/).filter(Boolean))].slice(0, MAX_SEARCH_TERMS);
}

/** A case-insensitive substring match, for any Prisma string field. */
export function containsText(term: string): { contains: string; mode: 'insensitive' } {
  return { contains: term, mode: 'insensitive' };
}

/**
 * {@link containsText} for a nullable column inside a NOT. SQL reads `NOT (notes ILIKE '%x%')`
 * as unknown when notes is NULL and drops the row; false for NULL keeps it.
 */
export function containsTextNotNull(term: string): { contains: string; mode: 'insensitive'; not: null } {
  return { ...containsText(term), not: null };
}

/** The text filter for a nullable column: {@link containsText}, or {@link containsTextNotNull} inside a NOT. */
export type NullableTextMatch = typeof containsText;

/**
 * A plural word without its trailing "s", so "fees" finds "Late fee" and
 * "dues" finds "Association Dues". It is always a substring of the word, so
 * it only ever widens a contains-match.
 */
export function singularTerm(term: string): string {
  return term.length >= MIN_STEMMED_LENGTH && term.endsWith('s') ? term.slice(0, -1) : term;
}

/**
 * Every word of `q` must match. `match` says where one word may appear, so
 * "santos 301" finds Santos in unit 301 and "juan santos" finds Juan Santos.
 * Null when `q` has no words, so callers can skip the clause.
 */
export function everyTerm<W>(q: string | undefined, match: (term: string) => W): { AND: W[] } | null {
  const terms = searchTerms(q);
  return terms.length ? { AND: terms.map(match) } : null;
}

/** A word in a person's first or last name. */
export function personNameTerm(term: string): Prisma.ResidentWhereInput {
  return { OR: [{ firstName: containsText(term) }, { lastName: containsText(term) }] };
}

/** 400 when a from/to pair is reversed. Both are yyyy-mm-dd, so string order is date order. */
export function assertDateOrder(from: string | undefined, to: string | undefined, _names: [string, string]): void {
  if (from && to && from > to) {
    throw new BadRequestException('The start date must be on or before the end date.');
  }
}

/**
 * A search split in two, so rows that match as typed always come before close ones.
 * No row is in both. `close` is null when no word has a close match.
 */
export interface SearchTiers<W> {
  exact: W | null;
  close: W | null;
}

/** What every Prisma `where` input can be combined with. */
interface Combinable<W> {
  AND?: W | W[];
  OR?: W[];
  NOT?: W | W[];
}

/**
 * Every word must match, as typed (`match`) or through its close match in `closeMatches`,
 * which holds a filter only for the words that have one. The close tier leaves out the
 * rows every word matches as typed. `match` gets the text filter for its nullable columns.
 */
export function searchTiers<W extends Combinable<W>>(
  terms: readonly string[],
  match: (term: string, nullableText: NullableTextMatch) => W,
  closeMatches: ReadonlyMap<string, W>,
): SearchTiers<W> {
  if (terms.length === 0) return { exact: null, close: null };
  const exact = { AND: terms.map((term) => match(term, containsText)) } as W;
  if (!terms.some((term) => closeMatches.has(term))) return { exact, close: null };

  const typedOrClose = terms.map((term) => {
    const close = closeMatches.get(term);
    return close ? ({ OR: [match(term, containsText), close] } as W) : match(term, containsText);
  });
  const asTyped = { AND: terms.map((term) => match(term, containsTextNotNull)) } as W;
  return { exact, close: { AND: [...typedOrClose, { NOT: asTyped } as W] } as W };
}

/**
 * One page over both tiers: the exact rows in their usual order, then the close ones in
 * the same order. `closeWhere` is null when the search has no close tier.
 */
export async function findExactFirst<W, T>(
  query: PaginationQueryDTO,
  { exactWhere, closeWhere }: { exactWhere: W; closeWhere: W | null },
  read: {
    find: (where: W, window: { skip: number; take: number }) => Promise<T[]>;
    count: (where: W) => Promise<number>;
  },
): Promise<{ rows: T[]; total: number }> {
  const skip = (query.page - 1) * query.limit;
  const [exactRows, exactTotal, closeTotal] = await Promise.all([
    read.find(exactWhere, { skip, take: query.limit }),
    read.count(exactWhere),
    closeWhere ? read.count(closeWhere) : 0,
  ]);
  const total = exactTotal + closeTotal;
  const room = query.limit - exactRows.length;
  if (!closeWhere || closeTotal === 0 || room === 0) return { rows: exactRows, total };

  const closeRows = await read.find(closeWhere, { skip: Math.max(0, skip - exactTotal), take: room });
  return { rows: [...exactRows, ...closeRows], total };
}
