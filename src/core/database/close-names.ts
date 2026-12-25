import { Prisma } from '@prisma/client';

import { closeSearchWord, isCloseTo, isCloseToEmail, letterSwaps } from '../../common/utils/close-match.util';
import type { TenantClient } from './tenant-context';

/**
 * Low on purpose: pg_trgm only narrows the names down, and close-match.util decides. One
 * changed letter in the middle of a short name leaves it about a third of its trigrams.
 */
const MIN_WORD_SIMILARITY = 0.3;

/**
 * The most names one word contributes, most similar first. Prisma binds every id as its
 * own parameter, so MAX_SEARCH_TERMS words at this cap stay under Postgres's limit (32,766).
 */
const MAX_CLOSE_NAMES = 5_000;

/** Where a lookup reads: one organization. */
interface CloseNameLookup {
  client: Pick<TenantClient, '$transaction' | '$executeRaw' | '$queryRaw'>;
  organizationId: string;
}

interface NamedRow {
  id: string;
  name: string;
  email: string | null;
}

/** The ids each search word is a likely misspelling of. A word with none is left out. */
export type CloseNames = ReadonlyMap<string, string[]>;

/** Tenants whose name, or email too with `withEmail`, is close to a word but does not contain it. */
export function findCloseResidents(
  lookup: CloseNameLookup,
  terms: readonly string[],
  { withEmail = false }: { withEmail?: boolean } = {},
): Promise<CloseNames> {
  const email = withEmail ? Prisma.sql`"email"` : Prisma.sql`NULL::text`;
  const residents = Prisma.sql`
    SELECT "id", "first_name" || ' ' || "last_name" AS "name", ${email} AS "email"
    FROM "residents" WHERE "organization_id" = ${lookup.organizationId}`;
  return findCloseNames(lookup, terms, residents);
}

/**
 * Members whose name or email is close to a word but does not contain it. Users belong to
 * no organization and have no row level security, so the membership is what scopes them.
 */
export function findCloseMembers(lookup: CloseNameLookup, terms: readonly string[]): Promise<CloseNames> {
  const members = Prisma.sql`
    SELECT "members"."id", "users"."name", "users"."email"
    FROM "members" JOIN "users" ON "users"."id" = "members"."user_id"
    WHERE "members"."organization_id" = ${lookup.organizationId}`;
  return findCloseNames(lookup, terms, members);
}

/** One batch, so `set_config` and the reads share a connection and the organization's RLS applies to them. */
async function findCloseNames(
  { client, organizationId }: CloseNameLookup,
  terms: readonly string[],
  people: Prisma.Sql,
): Promise<CloseNames> {
  const searched = terms.flatMap((term) => {
    const word = closeSearchWord(term);
    return word ? [{ term, word }] : [];
  });
  if (searched.length === 0) return new Map();

  const [, ...candidates] = (await client.$transaction([
    client.$executeRaw`SELECT set_config('app.current_org_id', ${organizationId}, true)`,
    ...searched.map(({ term, word }) => client.$queryRaw(closeNameSql(people, term, word))),
  ])) as [number, ...NamedRow[][]];

  return new Map(
    searched.flatMap(({ term, word }, index) => {
      const close = candidates[index].filter((person) => isClosePerson(word, person)).map((person) => person.id);
      return close.length ? [[term, close] as const] : [];
    }),
  );
}

function isClosePerson(word: string, { name, email }: NamedRow): boolean {
  return isCloseTo(word, name) || (email !== null && isCloseToEmail(word, email));
}

/**
 * Names that share enough trigrams with `word`, with and without their spaces, or that
 * contain it with two neighbouring letters swapped, which few trigrams of a short word
 * survive. Names that contain `term` are left out: they already match as typed.
 */
function closeNameSql(people: Prisma.Sql, term: string, word: string): Prisma.Sql {
  const swapPatterns = letterSwaps(word).map((swap) => `%${swap}%`);
  return Prisma.sql`
    SELECT "id", "name", "email"
    FROM (
      SELECT *, lower("name" || ' ' || coalesce("email", '')) AS "typed", translate(lower("name"), ' .-''', '') AS "joined"
      FROM (${people}) AS "people"
    ) AS "searched"
    WHERE strpos("typed", ${term.toLowerCase()}) = 0
      AND (
        word_similarity(${word}, "typed" || ' ' || "joined") >= ${MIN_WORD_SIMILARITY}
        OR "typed" LIKE ANY (${swapPatterns}::text[])
      )
    ORDER BY word_similarity(${word}, "typed" || ' ' || "joined") DESC, "id"
    LIMIT ${MAX_CLOSE_NAMES}`;
}
