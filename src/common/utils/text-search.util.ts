import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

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
export function assertDateOrder(from: string | undefined, to: string | undefined, names: [string, string]): void {
  if (from && to && from > to) {
    throw new BadRequestException(`\`${names[0]}\` must be on or before \`${names[1]}\`.`);
  }
}
