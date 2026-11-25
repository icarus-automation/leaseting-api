import { Prisma } from '@prisma/client';
import { z } from 'zod';

export const searchSchema = z.string().trim().min(1).max(80).optional().catch(undefined);

const MAX_TERMS = 6;

/** The words of a typed name, at most six of them. */
export function nameTerms(search: string): string[] {
  return search.split(/\s+/).filter(Boolean).slice(0, MAX_TERMS);
}

export function nameWhere(search: string | undefined): Prisma.ResidentWhereInput {
  if (!search) return {};
  return {
    AND: nameTerms(search).map((term) => ({
      OR: [
        { firstName: { contains: term, mode: 'insensitive' as const } },
        { lastName: { contains: term, mode: 'insensitive' as const } },
      ],
    })),
  };
}

/** Case and spacing do not make two names different. */
export function sameName(left: string, right: string): boolean {
  return normalizeName(left) === normalizeName(right);
}

function normalizeName(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLocaleLowerCase();
}
