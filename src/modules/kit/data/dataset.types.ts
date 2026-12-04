import { z } from 'zod';

import { dateOnlyToday } from '../../../common/utils/date.util';
import type { Permission } from '../../../core/auth/permissions';
import type { PropertyScope } from '../../../core/auth/property-scope';
import type { TenantClient } from '../../../core/database/tenant-context';

export type ColumnKind = 'text' | 'money' | 'number' | 'percent' | 'date';

export interface DatasetColumn {
  id: string;
  header: string;
  kind: ColumnKind;
  hint?: string;
}

export type DatasetValue = string | number | Date | null;
export type DatasetRow = Record<string, DatasetValue>;


export interface DatasetContext {
  client: TenantClient;
  organizationId: string;
  /** The asker's property limits: every dataset reads within them. */
  propertyScope: PropertyScope;
}
export interface KitDataset {
  readonly id: string;
  readonly permission?: Permission;
  readonly title: string;
  readonly summary: string;
  readonly paramsDoc: string;
  /**
   * True when the dataset narrows to the tenants a request is about. Kit hands
   * it their ids as `residentIds`: the router never names a tenant to it.
   */
  readonly byResident: boolean;
  readonly columns: readonly DatasetColumn[];
  readonly defaultColumns: readonly string[];
  describeFilters(rawParams: unknown): string[];
  run(context: DatasetContext, rawParams: unknown, limit: number): Promise<DatasetRun>;
}

export interface DatasetRun {
  rows: DatasetRow[];
  applied: string[];
}

export interface DatasetResult {
  dataset: KitDataset;
  rows: DatasetRow[];
  truncated: boolean;
  applied: string[];
}

export interface DatasetConfig<P> {
  id: string;
  permission?: Permission;
  title: string;
  summary: string;
  paramsDoc: string;
  byResident?: boolean;
  params: z.ZodType<P>;
  columns: DatasetColumn[];
  defaultColumns: string[];
  describe(params: P): string[];
  fetch(context: DatasetContext, params: P, limit: number): Promise<DatasetRow[]>;
}

export function defineDataset<P>(config: DatasetConfig<P>): KitDataset {
  return {
    id: config.id,
    permission: config.permission,
    title: config.title,
    summary: config.summary,
    paramsDoc: config.paramsDoc,
    byResident: config.byResident ?? false,
    columns: config.columns,
    defaultColumns: config.defaultColumns,
    describeFilters: (rawParams) => config.describe(resolve(config, rawParams)),
    run: async (context, rawParams, limit) => {
      const params = resolve(config, rawParams);
      return { rows: await config.fetch(context, params, limit), applied: config.describe(params) };
    },
  };
}

function resolve<P>(config: DatasetConfig<P>, rawParams: unknown): P {
  const parsed = config.params.safeParse(rawParams ?? {});
  return parsed.success ? parsed.data : config.params.parse({});
}

export const scopeSchema = z.enum(['active', 'archived', 'all']).default('active').catch('active');
export type Scope = z.infer<typeof scopeSchema>;

export const SCOPE_PHRASE: Record<Scope, string> = {
  active: 'current records only',
  archived: 'archived records only',
  all: 'current and archived records',
};

export function archivedFilter(scope: Scope): { isArchived?: boolean } {
  if (scope === 'all') return {};
  return { isArchived: scope === 'archived' };
}

export const idSchema = z.uuid().optional().catch(undefined);

/** Set by Kit from a mention or a resolved name, never by the router. */
export const residentIdsSchema = z.array(z.uuid()).min(1).max(200).optional().catch(undefined);

/** How a dataset says which tenants it was narrowed to. */
export function residentsPhrase(residentIds: readonly string[] | undefined): string | null {
  if (!residentIds) return null;
  return residentIds.length === 1 ? 'one tenant' : `${residentIds.length} tenants`;
}

export const flagSchema = z
  .preprocess(
    (value) => (typeof value === 'string' ? value.trim().toLowerCase() === 'true' : value),
    z.boolean().optional(),
  )
  .catch(undefined);

export const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .optional()
  .catch(undefined);

export function resolveAsOf(value: string | undefined): Date {
  const today = dateOnlyToday();
  if (!value) return today;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) || parsed > today ? today : parsed;
}

export function resolveDate(value: string | undefined, fallback: Date): Date {
  if (!value) return fallback;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? fallback : parsed;
}

export function addDays(date: Date, days: number): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + days));
}
