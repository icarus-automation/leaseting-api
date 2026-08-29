import { z } from 'zod';

import { MONTH_ABBREVIATIONS } from './month-names.const';

/**
 * The grids that accept a natural-language filter.
 *
 * Units is deliberately absent: it has no filter surface to translate into,
 * and a bar that accepts a sentence then quietly ignores it is worse than no
 * bar at all.
 */
export const GRID_IDS = ['tenants', 'bills', 'leases'] as const;
export type GridId = (typeof GRID_IDS)[number];

/** A value as it lands on the query string. */
export type FilterValue = string | number | boolean;

/**
 * Every query param any grid may emit.
 *
 * Listed rather than left as `string` because the whole feature turns on the
 * prompt, the grammar and the grid's own DTO agreeing on one set of names. A
 * free-form key type lets a grid emit `dueBefore` where the DTO reads `dueTo`,
 * and nothing fails — the param is simply ignored and the table comes back
 * wider than the sentence asked for, with a chip claiming otherwise.
 */
export type GridFilterKey =
  | 'q'
  | 'propertyId'
  // Bills.
  | 'type'
  | 'status'
  | 'overdue'
  | 'dueToday'
  | 'dueFrom'
  | 'dueTo'
  | 'amountMin'
  | 'amountMax'
  | 'hasReading'
  // Leases.
  | 'active'
  | 'expiringInDays'
  | 'endFrom'
  | 'endTo'
  // Tenants.
  | 'billType'
  | 'hasBalance'
  | 'balanceMin'
  | 'overdueOnly'
  | 'scope';

export type GridFilters = Partial<Record<GridFilterKey, FilterValue>>;

/**
 * One applied filter, as the user sees it.
 *
 * Chips are the whole trust mechanism of this feature. A sentence that turns
 * into an opaque result set is a black box the manager has to take on faith;
 * the same sentence turned into four labelled, removable chips is something
 * they can read, correct and learn the filter surface from. `key` is the query
 * param it removes, so dismissing a chip is a plain deletion rather than a
 * second round-trip through the parser. A chip covering two params carries
 * both, comma-separated — a date range reads as one thing and has to come off
 * as one thing.
 */
export interface FilterChip {
  key: string;
  /** The filter's name, e.g. "Property". */
  label: string;
  /** The value in the reader's words, e.g. "Mabini Residences". */
  value: string;
}

/** Properties the parser may resolve a name against, loaded once per request. */
export interface GridReferences {
  properties: { id: string; name: string; city: string }[];
}

/** What one grid's grammar produces, before it becomes a query string. */
export interface GridTranslation {
  filters: GridFilters;
  chips: FilterChip[];
  /** Phrases understood but not resolvable — an unknown property name. */
  unresolved: string[];
}

/**
 * One grid's filter grammar, with its parsed shape erased.
 *
 * The type is erased at this boundary on purpose: the catalog holds three
 * grammars with unrelated fields side by side, and {@link defineGrid} is where
 * the real type is checked. Nothing outside that factory sees `unknown`.
 */
export interface GridGrammar {
  readonly id: GridId;
  /** Client route these filters apply to. */
  readonly route: string;
  /** How the filters read in the prompt, one per line. */
  readonly fieldDocs: string;
  /** Examples that pin down the tricky readings for this grid. */
  readonly examples: string;
  /** The shape the model is asked to fill, for structured output. */
  readonly schema: z.ZodType<unknown>;
  /** Raw model output to query params and chips, in one step. */
  translate(raw: unknown, references: GridReferences): GridTranslation;
}

/**
 * One grid's grammar before its type is erased.
 *
 * The same object feeds three consumers: `schema` validates whatever the model
 * returns, `fieldDocs` is pasted into the prompt that produced it, and
 * `translate` turns the result into query params and chips. Keeping them in one
 * place is what stops the prompt describing a filter the DTO does not have —
 * the failure mode that makes this class of feature feel broken.
 */
export interface GridConfig<P> {
  id: GridId;
  route: string;
  fieldDocs: string;
  examples: string;
  /**
   * Every field must be optional with a `.catch()`. The parser is a language
   * model filling in a form: it must always be able to leave the form blank,
   * and {@link resolveParsed} relies on the empty form being valid.
   */
  schema: z.ZodType<P>;
  translate(parsed: P, references: GridReferences): GridTranslation;
}

export function defineGrid<P>(config: GridConfig<P>): GridGrammar {
  return {
    id: config.id,
    route: config.route,
    fieldDocs: config.fieldDocs,
    examples: config.examples,
    schema: config.schema,
    translate: (raw, references) => config.translate(resolveParsed(config.schema, raw), references),
  };
}

/**
 * Filters come from a completion, so they are a suggestion rather than an
 * input. A shape we cannot use falls back to an empty form — an unfiltered
 * grid is recoverable, a failed request is not.
 *
 * The empty form is parsed rather than assumed so a schema's own defaults still
 * apply, and it is parsed *safely*: a grammar that grew a required field would
 * otherwise throw from inside the path that exists to survive a bad parse, and
 * the filter bar would answer a malformed completion with a 500.
 */
function resolveParsed<P>(schema: z.ZodType<P>, raw: unknown): P {
  const parsed = schema.safeParse(raw ?? {});
  if (parsed.success) return parsed.data;

  const empty = schema.safeParse({});
  return empty.success ? empty.data : ({} as P);
}

/**
 * Every grammar field is optional and every one ends in `.catch()`.
 *
 * The parser is a language model filling in a form from a sentence, so it must
 * always be able to leave the form blank, and one field it got wrong should
 * cost only that field. Falling back on the whole object would throw away the
 * filters it got right — which is how a request for one property quietly
 * returns the entire portfolio.
 */
export const textFilter = z.string().trim().min(1).max(120).optional().catch(undefined);

export const flagFilter = z
  .preprocess(
    // The model writes JSON by hand and reaches for "true" as readily as true.
    // `z.coerce.boolean()` is not an option: it reads "false" as true, turning
    // a filter into its opposite without failing anything.
    (value) => (typeof value === 'string' ? value.trim().toLowerCase() === 'true' : value),
    z.boolean().optional(),
  )
  .catch(undefined);

export const dateFilter = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .optional()
  .catch(undefined);

/** A peso figure. Negative money is not a filter anyone means. */
export const moneyFilter = z.coerce.number().min(0).optional().catch(undefined);

export const dayCountFilter = z.coerce.number().int().min(0).max(365).optional().catch(undefined);

/**
 * Money and dates as they read on a chip.
 *
 * Formatted by hand rather than through `toLocaleString`: the output is
 * compared in tests and read by users, and Intl's rendering of the same locale
 * differs between Node builds and ICU versions. A chip that says "Aug 1, 2026"
 * on one server and "1 Aug 2026" on another is a bug nobody can reproduce.
 */

/** "₱1,000" — whole pesos, since a filter figure is a round number. */
export function formatPeso(amount: number): string {
  const [whole, fraction] = amount.toFixed(2).split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return fraction === '00' ? `₱${grouped}` : `₱${grouped}.${fraction}`;
}

/** A yyyy-MM-dd filter as it reads on a chip: "1 Aug 2026". */
export function formatDate(iso: string): string {
  const date = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.getUTCDate()} ${MONTH_ABBREVIATIONS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}
