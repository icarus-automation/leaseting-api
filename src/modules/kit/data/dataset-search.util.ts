import { Prisma } from '@prisma/client';
import { z } from 'zod';

/**
 * A name the user typed, echoed back by the router verbatim.
 *
 * This is how Kit reaches one person. It cannot use an id — it has never been
 * shown one, and inventing one silently returns nothing — so a name is the
 * only handle a request like "a notice for Maria Santos" can carry.
 */
export const searchSchema = z.string().trim().min(1).max(80).optional().catch(undefined);

/** Enough for "Maria Clara de los Santos"; past that it is not a name. */
const MAX_TERMS = 6;

function terms(search: string): string[] {
  return search.split(/\s+/).filter(Boolean).slice(0, MAX_TERMS);
}

/**
 * Name matching that survives a full name.
 *
 * The obvious version — `firstName contains "Felix Aguilar"` OR `lastName
 * contains "Felix Aguilar"` — matches nobody, because the whole name is not a
 * substring of either half. It only ever worked when the user happened to type
 * one word, which made it look correct in testing and return zero rows in use.
 *
 * Each term is matched independently and all of them must land, so "Felix
 * Aguilar", "aguilar felix" and "felix" all find the same person while
 * "Felix Santos" finds neither.
 */
export function nameWhere(search: string | undefined): Prisma.TenantWhereInput {
  if (!search) return {};
  return {
    AND: terms(search).map((term) => ({
      OR: [
        { firstName: { contains: term, mode: 'insensitive' as const } },
        { lastName: { contains: term, mode: 'insensitive' as const } },
      ],
    })),
  };
}

/** The same rule against a name already loaded into memory. */
export function matchesName(name: string, search: string | undefined): boolean {
  if (!search) return true;
  const haystack = name.toLowerCase();
  return terms(search).every((term) => haystack.includes(term.toLowerCase()));
}
