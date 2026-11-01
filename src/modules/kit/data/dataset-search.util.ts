import { Prisma } from '@prisma/client';
import { z } from 'zod';

export const searchSchema = z.string().trim().min(1).max(80).optional().catch(undefined);

const MAX_TERMS = 6;

function terms(search: string): string[] {
  return search.split(/\s+/).filter(Boolean).slice(0, MAX_TERMS);
}

export function nameWhere(search: string | undefined): Prisma.ResidentWhereInput {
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

export function matchesName(name: string, search: string | undefined): boolean {
  if (!search) return true;
  const haystack = name.toLowerCase();
  return terms(search).every((term) => haystack.includes(term.toLowerCase()));
}
