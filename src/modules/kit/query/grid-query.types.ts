import type { ChargeItemSystemKey } from '@prisma/client';
import { z } from 'zod';

import { MONTH_ABBREVIATIONS } from './month-names.const';

/**
 * Each id is the staff list route it filters, without the slash. Filters are
 * that route's own query parameters.
 */
export const GRID_IDS = [
  'residents',
  'bills',
  'leases',
  'soa',
  'audit-events',
  'maintenance-requests',
  'payment-submissions',
] as const;
export type GridId = (typeof GRID_IDS)[number];

export type FilterValue = string | number | boolean;

export type GridFilterKey =
  | 'q'
  | 'propertyId'
  | 'type'
  | 'status'
  | 'overdue'
  | 'dueToday'
  | 'dueFrom'
  | 'dueTo'
  | 'amountMin'
  | 'amountMax'
  | 'hasReading'
  | 'active'
  | 'expiringInDays'
  | 'endFrom'
  | 'endTo'
  | 'billType'
  | 'hasBalance'
  | 'balanceMin'
  | 'overdueOnly'
  | 'scope'
  | 'charge'
  | 'smsStatus'
  | 'statementFrom'
  | 'statementTo'
  | 'area'
  | 'action'
  | 'actor'
  | 'from'
  | 'to'
  | 'createdFrom'
  | 'createdTo'
  | 'paidFrom'
  | 'paidTo';

export type GridFilters = Partial<Record<GridFilterKey, FilterValue>>;

export interface FilterChip {
  key: string;
  label: string;
  value: string;
}

export interface GridReferences {
  properties: { id: string; name: string; city: string }[];
  /** The organization's charge items, archived ones included: older bills still carry their names. */
  charges: { name: string; systemKey: ChargeItemSystemKey | null }[];
}

export interface GridTranslation {
  filters: GridFilters;
  chips: FilterChip[];
  unresolved: string[];
}

export interface GridGrammar {
  readonly id: GridId;
  readonly route: string;
  readonly fieldDocs: string;
  readonly examples: string;
  readonly schema: z.ZodType<unknown>;
  translate(raw: unknown, references: GridReferences): GridTranslation;
}

export interface GridConfig<P> {
  id: GridId;
  route: string;
  fieldDocs: string;
  examples: string;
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

function resolveParsed<P>(schema: z.ZodType<P>, raw: unknown): P {
  const parsed = schema.safeParse(raw ?? {});
  if (parsed.success) return parsed.data;

  const empty = schema.safeParse({});
  return empty.success ? empty.data : ({} as P);
}

export const textFilter = z.string().trim().min(1).max(120).optional().catch(undefined);

export const flagFilter = z
  .preprocess(
    (value) => (typeof value === 'string' ? value.trim().toLowerCase() === 'true' : value),
    z.boolean().optional(),
  )
  .catch(undefined);

export const dateFilter = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .optional()
  .catch(undefined);

export const moneyFilter = z.coerce.number().min(0).optional().catch(undefined);

export const dayCountFilter = z.coerce.number().int().min(0).max(365).optional().catch(undefined);


export function formatPeso(amount: number): string {
  const [whole, fraction] = amount.toFixed(2).split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return fraction === '00' ? `₱${grouped}` : `₱${grouped}.${fraction}`;
}

export function formatDate(iso: string): string {
  const date = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.getUTCDate()} ${MONTH_ABBREVIATIONS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}
