import { z } from 'zod';

import { dateOnlyToday } from '../../../common/utils/date.util';
import type { TenantClient } from '../../../core/database/tenant-context';

/**
 * What a dataset column holds.
 *
 * The kind travels with the value all the way to the renderers, which is what
 * lets an xlsx carry a real number where a pdf carries "₱12,500.00" — the same
 * row, formatted for the medium it lands in.
 */
export type ColumnKind = 'text' | 'money' | 'number' | 'percent' | 'date';

export interface DatasetColumn {
  /** Stable id the model selects by; never shown to the reader. */
  id: string;
  /** Header as it appears in the document. */
  header: string;
  kind: ColumnKind;
  /** One short line so the model knows what it is choosing. */
  hint?: string;
}

/** Native values, not rendered strings — see {@link ColumnKind}. */
export type DatasetValue = string | number | Date | null;
export type DatasetRow = Record<string, DatasetValue>;

/**
 * One read-only, tenant-scoped view of the organization's own records.
 *
 * The param type is erased at this boundary on purpose: the catalog holds
 * datasets with unrelated filters side by side, and {@link defineDataset} is
 * where the real type is checked. Nothing outside that factory sees `unknown`.
 */
export interface KitDataset {
  readonly id: string;
  /** Plain-language name, used as a fallback document title. */
  readonly title: string;
  /** One line for the planner prompt — the question this answers. */
  readonly summary: string;
  /** How the filters read in the planner prompt. */
  readonly paramsDoc: string;
  readonly columns: readonly DatasetColumn[];
  /** Column ids, in order, for when the model picks none itself. */
  readonly defaultColumns: readonly string[];
  run(client: TenantClient, rawParams: unknown, limit: number): Promise<DatasetRow[]>;
}

/** Rows actually read for one turn, plus whether the cap cut the list short. */
export interface DatasetResult {
  dataset: KitDataset;
  rows: DatasetRow[];
  /** True when more rows matched than the caller asked for. */
  truncated: boolean;
}

export interface DatasetConfig<P> {
  id: string;
  title: string;
  summary: string;
  paramsDoc: string;
  /**
   * Every field must be optional with a default. The planner is a language
   * model filling in a form: it must always be able to leave the form blank,
   * and `parse({})` below relies on that being valid.
   */
  params: z.ZodType<P>;
  columns: DatasetColumn[];
  defaultColumns: string[];
  fetch(client: TenantClient, params: P, limit: number): Promise<DatasetRow[]>;
}

export function defineDataset<P>(config: DatasetConfig<P>): KitDataset {
  return {
    id: config.id,
    title: config.title,
    summary: config.summary,
    paramsDoc: config.paramsDoc,
    columns: config.columns,
    defaultColumns: config.defaultColumns,
    run: (client, rawParams, limit) => {
      // Params come from a completion, so they are a suggestion rather than an
      // input. A shape we cannot use falls back to the dataset's own defaults —
      // an unfiltered answer is recoverable, a failed request is not.
      const parsed = config.params.safeParse(rawParams ?? {});
      const params = parsed.success ? parsed.data : config.params.parse({});
      return config.fetch(client, params, limit);
    },
  };
}

/**
 * Filters that read the same way across every dataset that has them.
 *
 * Every one ends in `.catch()`. The planner fills these in from a sentence, and
 * one field it got wrong should cost only that field — falling back on the
 * whole object would throw away the filters it got right, which is how a
 * request for one property quietly returns the entire portfolio.
 */
export const scopeSchema = z.enum(['active', 'archived', 'all']).default('active').catch('active');
export type Scope = z.infer<typeof scopeSchema>;

/**
 * Archived rows are real records the user may legitimately want — a report on
 * last year's tenants is a normal request — so `all` and `archived` are offered
 * rather than the flag being hidden.
 */
export function archivedFilter(scope: Scope): { isArchived?: boolean } {
  if (scope === 'all') return {};
  return { isArchived: scope === 'archived' };
}

/**
 * An id only counts when it looks like one. The planner has never seen a real
 * uuid, so anything it puts here is invented — this is what stops an invented
 * one silently narrowing a report to nothing.
 */
export const idSchema = z.uuid().optional().catch(undefined);

/** A calendar date the planner may quote from the user's sentence. */
export const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .optional()
  .catch(undefined);

/**
 * A cut-off date, never in the future. A statement headed with a date that has
 * not happened reads as fact and is not one — the same rule the AR report
 * enforces, except Kit clamps where the report refuses, since there is nobody
 * to hand a validation error back to.
 */
export function resolveAsOf(value: string | undefined): Date {
  const today = dateOnlyToday();
  if (!value) return today;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) || parsed > today ? today : parsed;
}

/** A window bound with no upper limit — payment ranges, renewal horizons. */
export function resolveDate(value: string | undefined, fallback: Date): Date {
  if (!value) return fallback;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? fallback : parsed;
}

/** UTC-safe day arithmetic, matching how `@db.Date` columns come back. */
export function addDays(date: Date, days: number): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + days));
}
