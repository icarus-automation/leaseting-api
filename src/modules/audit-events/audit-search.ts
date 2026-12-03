import { AuditAction, AuditTargetType, Prisma } from '@prisma/client';

import { containsText, searchTerms, singularTerm } from '../../common/utils/text-search.util';

const MIN_SNAPSHOT_LENGTH = 4;
const MIN_STEM_LENGTH = 4;

/** A trailing inflection, so "void" matches "voided" and "permission" matches "permissions". */
const TOKEN_SUFFIX = /^(?:ed|d|ing|es|s)$/;

export interface AuditSearchEntry {
  action: AuditAction;
  targetType: AuditTargetType;
  targetLabel: string | null;
  before?: unknown;
  after?: unknown;
}

/**
 * One search word, matched if it shows up in the target's name, the action,
 * the kind of record, or the stored before/after text.
 * Short words stay off the snapshot: "car" would otherwise match "card".
 */
export function auditTermWhere(term: string): Prisma.AuditEventWhereInput {
  const needle = singularTerm(term.trim().toLowerCase());
  const or: Prisma.AuditEventWhereInput[] = [{ targetLabel: containsText(needle) }];
  const actions = auditActionsMatching(needle);
  const targetTypes = auditTargetTypesMatching(needle);
  if (actions.length > 0) or.push({ action: { in: actions } });
  if (targetTypes.length > 0) or.push({ targetType: { in: targetTypes } });
  if (searchesSnapshot(needle)) {
    const snapshot: Prisma.JsonNullableFilter = { string_contains: needle, mode: 'insensitive' };
    or.push({ before: snapshot }, { after: snapshot });
  }
  return { OR: or };
}

/** Same rules as {@link auditTermWhere}, for tests and any in-memory check. */
export function auditEntryMatchesTerm(term: string, entry: AuditSearchEntry): boolean {
  const needle = singularTerm(term.trim().toLowerCase());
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
  if (needle.length < MIN_STEM_LENGTH) return false;
  const extra = token.slice(needle.length);
  return token.startsWith(needle) && TOKEN_SUFFIX.test(extra);
}

function searchesSnapshot(needle: string): boolean {
  return needle.length >= MIN_SNAPSHOT_LENGTH || /^\d/.test(needle);
}

function snapshotText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.toLowerCase();
  return JSON.stringify(value).toLowerCase();
}
