import { AuditAction, AuditTargetType, Prisma } from '@prisma/client';

import { containsText, searchTerms, singularTerm } from '../../common/utils/text-search.util';

const MIN_SNAPSHOT_LENGTH = 4;
const MIN_STEM_LENGTH = 4;

/**
 * The most snapshot matches one word contributes, newest first. Prisma binds
 * every id as its own parameter, so MAX_SEARCH_TERMS words at this cap must
 * stay well under its Postgres bind limit (32,766). The list is newest first
 * too, so the cap only trims matches thousands of entries back.
 */
export const MAX_SNAPSHOT_MATCHES = 5_000;

/** A trailing inflection, so "void" matches "voided" and "permission" matches "permissions". */
const TOKEN_SUFFIX = /^(?:ed|d|ing|es|s)$/;

/**
 * Irregular forms in action names, read as the word people type. No suffix
 * rule turns "override" into PARKING_RATE_OVERRIDDEN.
 */
const IRREGULAR_FORMS: Readonly<Record<string, string>> = {
  overridden: 'override',
  overrode: 'override',
  overriding: 'override',
};

export interface AuditSearchEntry {
  action: AuditAction;
  targetType: AuditTargetType;
  targetLabel: string | null;
  before?: unknown;
  after?: unknown;
}

/** The lowercase, singular form one search word is matched as. */
export function auditSearchNeedle(term: string): string {
  return singularTerm(term.trim().toLowerCase());
}

/** The needle, when this word also searches the stored before/after text. */
export function snapshotNeedle(term: string): string | null {
  const needle = auditSearchNeedle(term);
  return needle && searchesSnapshot(needle) ? needle : null;
}

/**
 * One search word, matched if it shows up in the target's name, the action,
 * the kind of record, or the stored before/after text.
 * Short words stay off the snapshot: "car" would otherwise match "card".
 *
 * `snapshotMatchIds` are the events whose before/after text holds the word,
 * from {@link snapshotMatchSql}. Prisma's Json filters cannot cast jsonb to
 * text (they emit `lower(jsonb)` or require a JSON string), so that match
 * runs as SQL and comes back here as ids.
 */
export function auditTermWhere(term: string, snapshotMatchIds: readonly string[] = []): Prisma.AuditEventWhereInput {
  const needle = auditSearchNeedle(term);
  const or: Prisma.AuditEventWhereInput[] = [{ targetLabel: containsText(needle) }];
  const actions = auditActionsMatching(needle);
  const targetTypes = auditTargetTypesMatching(needle);
  if (actions.length > 0) or.push({ action: { in: actions } });
  if (targetTypes.length > 0) or.push({ targetType: { in: targetTypes } });
  if (searchesSnapshot(needle) && snapshotMatchIds.length > 0) or.push({ id: { in: [...snapshotMatchIds] } });
  return { OR: or };
}

/**
 * The organization's events whose before or after text contains `needle`,
 * newest first. Run it with `app.current_org_id` set, like every tenant query.
 */
export function snapshotMatchSql(organizationId: string, needle: string): Prisma.Sql {
  const pattern = containsLikePattern(needle);
  return Prisma.sql`
    SELECT "id" FROM "audit_events"
    WHERE "organization_id" = ${organizationId}
      AND ("before"::text ILIKE ${pattern} OR "after"::text ILIKE ${pattern})
    ORDER BY "created_at" DESC, "id" DESC
    LIMIT ${MAX_SNAPSHOT_MATCHES}`;
}

/**
 * A LIKE pattern for `needle` anywhere in the text. `%`, `_` and `\` in the
 * needle are taken literally; backslash is Postgres's default LIKE escape.
 */
export function containsLikePattern(needle: string): string {
  return `%${needle.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
}

/** Same rules as {@link auditTermWhere}, for tests and any in-memory check. */
export function auditEntryMatchesTerm(term: string, entry: AuditSearchEntry): boolean {
  const needle = auditSearchNeedle(term);
  if (!needle) return false;
  if (entry.targetLabel?.toLowerCase().includes(needle)) return true;
  if (termMatchesEntity(needle, entry.action) || termMatchesEntity(needle, entry.targetType)) return true;
  if (!searchesSnapshot(needle)) return false;
  return snapshotText(entry.before).includes(needle) || snapshotText(entry.after).includes(needle);
}

/** Actions whose name contains this word, such as "void" and PAYMENT_VOIDED. */
export function auditActionsMatching(term: string): AuditAction[] {
  return matchingEnums(AuditAction, singularTerm(term.trim().toLowerCase()));
}

/** Target types whose name contains this word, such as "rate" and RATE_PLAN. */
export function auditTargetTypesMatching(term: string): AuditTargetType[] {
  return matchingEnums(AuditTargetType, singularTerm(term.trim().toLowerCase()));
}

/** Every word of `q` must match, the same way the list query combines them. */
export function auditEntryMatchesSearch(q: string | undefined, entry: AuditSearchEntry): boolean {
  const terms = searchTerms(q);
  return terms.length > 0 && terms.every((term) => auditEntryMatchesTerm(term, entry));
}

function matchingEnums<T extends Record<string, string>>(enumObject: T, needle: string): Array<T[keyof T]> {
  const values = Object.values(enumObject) as Array<T[keyof T]>;
  return [...new Set(values)].filter((value) => termMatchesEntity(needle, value));
}

function termMatchesEntity(term: string, value: string): boolean {
  const needle = singularTerm(term.toLowerCase());
  if (!needle) return false;
  return value
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .some((token) => tokenMatches(needle, token));
}

function tokenMatches(needle: string, token: string): boolean {
  if (needle === token || needle === singularTerm(token)) return true;
  if (baseForm(needle) === baseForm(token)) return true;
  if (needle.length < MIN_STEM_LENGTH) return false;
  const extra = token.slice(needle.length);
  return token.startsWith(needle) && TOKEN_SUFFIX.test(extra);
}

function baseForm(word: string): string {
  return IRREGULAR_FORMS[word] ?? word;
}

function searchesSnapshot(needle: string): boolean {
  return needle.length >= MIN_SNAPSHOT_LENGTH || /^\d/.test(needle);
}

function snapshotText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.toLowerCase();
  return JSON.stringify(value).toLowerCase();
}
