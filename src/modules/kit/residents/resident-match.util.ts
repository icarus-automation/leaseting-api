import { sameName } from '../data/dataset-search.util';
import type { KitResident, NamedResident } from './resident-lookup';

export type NamedResidentPick =
  | { kind: 'found'; residents: KitResident[] }
  | { kind: 'no_match' }
  | { kind: 'ambiguous'; candidates: KitResident[] };

export interface NamedResidentOptions {
  /** The request is about one tenant: a letter to them, or their account. */
  single: boolean;
  /** Tenants mentioned earlier in the conversation, which settle a tie. */
  recentResidentIds: readonly string[];
}

/**
 * Decides which tenants a typed name means. A name that exactly matches two
 * people never resolves to either: Kit asks which one instead of guessing.
 *
 * - A request about one tenant looks at active tenants first, and needs one
 *   person: a single exact match, a single partial match, or a single one of
 *   the candidates mentioned earlier in the conversation.
 * - A list narrowed by a partial name ("tenants named Santos") keeps everyone
 *   it matches, archived too, so the dataset's own scope filter still applies.
 */
export function pickNamedResidents(
  candidates: readonly NamedResident[],
  search: string,
  options: NamedResidentOptions,
): NamedResidentPick {
  const active = candidates.filter((candidate) => !candidate.isArchived);
  const tier = options.single && active.length > 0 ? active : candidates;
  if (tier.length === 0) return { kind: 'no_match' };

  const exact = tier.filter((candidate) => sameName(candidate.name, search));
  if (exact.length === 1) return found(exact);
  if (exact.length === 0 && !options.single) return found(tier);

  const pool = exact.length > 0 ? exact : tier;
  if (pool.length === 1) return found(pool);

  const recent = pool.filter((candidate) => options.recentResidentIds.includes(candidate.id));
  if (recent.length === 1) return found(recent);

  return { kind: 'ambiguous', candidates: pool.map(toKitResident) };
}

function found(residents: readonly NamedResident[]): NamedResidentPick {
  return { kind: 'found', residents: residents.map(toKitResident) };
}

function toKitResident({ id, name, unitNo, propertyName }: NamedResident): KitResident {
  return { id, name, unitNo, propertyName };
}
