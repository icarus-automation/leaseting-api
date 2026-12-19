import { Injectable, Logger } from '@nestjs/common';

import { AiService } from '../../../core/ai/ai.service';
import { env } from '../../../core/config/env.config';
import { ChatMessage } from '../../../core/ai/ai.types';
import type { Permission } from '../../../core/auth/permissions';
import type { PropertyScope } from '../../../core/auth/property-scope';
import { PrismaService } from '../../../core/database/prisma.service';
import { withTenantContext } from '../../../core/database/tenant-context';
import { toDateOnly } from '../../reports/report-format.util';
import { type KitResident, findResidentsNamed } from '../residents/resident-lookup';
import { pickNamedResidents } from '../residents/resident-match.util';
import { DataPlan, DocumentShape, dataPlanSchema, describePlan, pickedResidentsPrompt, planPrompt } from './data-plan';
import { canReadDataset, findDataset } from './dataset-catalog';
import type { DatasetContext, DatasetResult, KitDataset } from './dataset.types';
import {
  type FindInput,
  type FindOutcome,
  ONE_PROPERTY_PHRASE,
  type PropertyOption,
  type UnitHistoryInput,
  type UnitHistoryOutcome,
  type UnresolvedProperty,
  findRecords,
  matchProperty,
  unitHistory,
} from './kit-lookup';

/**
 * The router may think before it answers, so it has no output cap (a cap cut
 * its JSON off mid-reasoning) and time to finish.
 */
const PLAN_TIMEOUT_MS = 90_000;

/**
 * Params only Kit may set. The router and the tools name a tenant in `search`
 * and a property in `property`; ids come from looking those up, never from a model.
 */
const KIT_ONLY_PARAMS = ['search', 'residentId', 'residentIds', 'property', 'propertyId', 'unitId', 'unitIds'] as const;

export const PARKING_ACCESS_DENIED = "You don't have access to parking data.";

export const MORNING_BRIEF_ACCESS_DENIED =
  "You don't have access to the morning brief, so I can't list what needs attention today. " +
  'An admin can add View morning brief to your role.';

export const DEPOSITS_ACCESS_DENIED =
  "You don't have access to payments, so I can't show deposits. An admin can add View payments to your role.";

/** What Kit says when the asker may not read `dataset`: the guarded datasets besides parking are named here. */
export function accessDeniedReply(dataset: string | null | undefined): string {
  if (dataset === 'attention') return MORNING_BRIEF_ACCESS_DENIED;
  if (dataset === 'deposits') return DEPOSITS_ACCESS_DENIED;
  return PARKING_ACCESS_DENIED;
}

/** Datasets the eval breaks on purpose (KIT_FAIL_DATASETS), never set in production. */
const FAILING_DATASETS = new Set(
  (env.KIT_FAIL_DATASETS ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean),
);

export interface PlanRequest {
  organizationId: string;
  instruction: string;
  history: ChatMessage[];
  /** The tenants the user picked with @, so the router knows the request names them. */
  residents?: readonly KitResident[];
}

export interface ResidentTargetRequest {
  organizationId: string;
  /** The asker's property limits; records outside them are never read. */
  propertyScope: PropertyScope;
  /**
   * Tenants already checked against the asker's scope, picked with @ or settled
   * earlier in this turn. They replace any name the router put in the plan.
   */
  residents?: readonly KitResident[];
  /** Tenants mentioned earlier in the conversation, which settle a tie between same-name tenants. */
  recentResidentIds?: readonly string[];
}

export interface ReadRequest extends PlanRequest, ResidentTargetRequest {
  limit: number;
  plan?: DataPlan;
  permissions?: readonly Permission[];
}

/** Who a request is about. An empty list means it names nobody. */
export type ResidentTarget =
  | { kind: 'residents'; residents: KitResident[] }
  | { kind: 'no_match'; search: string }
  | { kind: 'ambiguous'; search: string; candidates: KitResident[] }
  | { kind: 'unavailable'; reason: string };

/**
 * What a read came to. `unavailable` is a query that errored, with the
 * dataset's title when one was being read: the router failing is `unplanned`,
 * and a dataset Kit does not have is `unsupported`. `forbidden` names the
 * dataset the asker may not read.
 */
export type KitReadOutcome =
  | { kind: 'records'; result: DatasetResult; shape: DocumentShape | null; residents: KitResident[] }
  | { kind: 'no_match'; search: string }
  | { kind: 'ambiguous'; search: string; candidates: KitResident[] }
  | { kind: 'no_records_needed'; shape: DocumentShape | null }
  | { kind: 'unsupported'; dataset: string; shape: DocumentShape | null }
  | { kind: 'unplanned'; reason: string }
  | { kind: 'off_topic' }
  | { kind: 'forbidden'; dataset: string | null }
  | { kind: 'property'; match: UnresolvedProperty }
  | { kind: 'unavailable'; reason: string; dataset?: string };

/** A lookup by name, unit or property, and where the asker may look. */
export type LookupRequest = ResidentTargetRequest;

export type KitPlanOutcome =
  | { ok: true; plan: DataPlan }
  | { ok: false; reason: string };

@Injectable()
export class KitDataService {
  private readonly logger = new Logger(KitDataService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ai: AiService,
  ) {}

  async read(request: ReadRequest): Promise<KitReadOutcome> {
    const routed: KitPlanOutcome = request.plan
      ? { ok: true, plan: request.plan }
      : await this.plan(request);
    if (!routed.ok) return { kind: 'unplanned', reason: routed.reason };

    const plan = routed.plan;
    if (plan.topic === 'off_topic') return { kind: 'off_topic' };
    if (!canReadDataset(plan.dataset, request.permissions)) return { kind: 'forbidden', dataset: plan.dataset ?? null };

    const shape = plan.shape ?? null;

    const dataset = findDataset(plan.dataset);
    if (!dataset) {
      const named = plan.dataset?.trim();
      if (!named) return { kind: 'no_records_needed', shape };
      this.logger.error(`Kit dataset "${named}" failed: no handler in the dataset catalog`);
      return { kind: 'unsupported', dataset: named, shape };
    }

    const property = await this.propertyFilter(plan, request);
    if (property.kind === 'unresolved') return { kind: 'property', match: property.match };
    if (property.kind === 'unavailable') return { ...property, dataset: dataset.title };

    const target = await this.targetResidents(plan, request);
    if (target.kind !== 'residents') return target;
    const residents = dataset.byResident ? target.residents : [];

    try {
      if (FAILING_DATASETS.has(dataset.id)) throw new Error('failed on purpose (KIT_FAIL_DATASETS)');
      const { rows, applied } = await dataset.run(
        this.datasetContext(request),
        datasetParams(plan.params, residents, property.property),
        request.limit + 1,
      );

      const truncated = rows.length > request.limit;

      return {
        kind: 'records',
        result: {
          dataset,
          rows: truncated ? rows.slice(0, request.limit) : rows,
          truncated,
          applied: namedProperty(applied, property.property),
        },
        shape,
        residents,
      };
    } catch (error) {
      return { ...this.unavailable(`Kit dataset "${dataset.id}" (${dataset.title})`, error), dataset: dataset.title };
    }
  }

  /**
   * Settles which tenants a planned request is about, by id. Picked tenants
   * win outright. Otherwise a name the router copied into `search` is looked up
   * within the asker's scope: no match, one tenant, or several to ask about.
   */
  async targetResidents(plan: DataPlan, request: ResidentTargetRequest): Promise<ResidentTarget> {
    if (request.residents && request.residents.length > 0) {
      return { kind: 'residents', residents: [...request.residents] };
    }

    const dataset = findDataset(plan.dataset);
    const search = searchOf(plan.params);
    if (!dataset?.byResident || !search) return { kind: 'residents', residents: [] };

    try {
      const candidates = await findResidentsNamed(this.datasetContext(request), search);
      const pick = pickNamedResidents(candidates, search, {
        single: isAboutOneResident(plan, dataset),
        recentResidentIds: request.recentResidentIds ?? [],
      });
      if (pick.kind === 'found') return { kind: 'residents', residents: pick.residents };
      if (pick.kind === 'ambiguous') return { kind: 'ambiguous', search, candidates: pick.candidates };
      return { kind: 'no_match', search };
    } catch (error) {
      return this.unavailable('Kit tenant lookup', error);
    }
  }

  /**
   * Tenants, units and properties matching what the user typed, within the
   * asker's properties. `unavailable` when the query errored.
   */
  async find(request: LookupRequest, input: FindInput): Promise<FindOutcome | { kind: 'unavailable'; reason: string }> {
    try {
      return await findRecords(this.datasetContext(request), input);
    } catch (error) {
      return this.unavailable('Kit find', error);
    }
  }

  /** Every lease one unit has had, newest first. `unavailable` when the query errored. */
  async unitHistory(
    request: LookupRequest,
    input: UnitHistoryInput,
    limit: number,
  ): Promise<UnitHistoryOutcome | { kind: 'unavailable'; reason: string }> {
    try {
      if (FAILING_DATASETS.has('leases')) throw new Error('failed on purpose (KIT_FAIL_DATASETS)');
      return await unitHistory(this.datasetContext(request), input, limit);
    } catch (error) {
      return this.unavailable('Kit unit history', error);
    }
  }

  async plan(request: PlanRequest): Promise<KitPlanOutcome> {
    if (!this.ai.isConfigured('router')) {
      return { ok: false, reason: 'router not configured' };
    }

    const picked = request.residents ?? [];
    try {
      const plan = await this.ai.object({
        role: 'router',
        organizationId: request.organizationId,
        system: planPrompt(toDateOnly(new Date())) + (picked.length > 0 ? pickedResidentsPrompt(picked) : ''),
        messages: [...request.history, { role: 'user', content: request.instruction }],
        schema: dataPlanSchema,
        timeoutMs: PLAN_TIMEOUT_MS,
        temperature: 0,
        describe: describePlan,
      });
      return { ok: true, plan };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Kit routing failed: ${reason}`);
      return { ok: false, reason };
    }
  }

  /** The property a plan names in `property`, looked up among the asker's properties. */
  private async propertyFilter(
    plan: DataPlan,
    request: ResidentTargetRequest,
  ): Promise<
    | { kind: 'resolved'; property: PropertyOption | null }
    | { kind: 'unresolved'; match: UnresolvedProperty }
    | { kind: 'unavailable'; reason: string }
  > {
    const name = textParam(plan.params, 'property');
    if (!name) return { kind: 'resolved', property: null };
    try {
      const match = await matchProperty(this.datasetContext(request), name);
      return match.kind === 'found' ? { kind: 'resolved', property: match.property } : { kind: 'unresolved', match };
    } catch (error) {
      return this.unavailable('Kit property lookup', error);
    }
  }

  private datasetContext(request: ResidentTargetRequest): DatasetContext {
    return {
      client: withTenantContext(this.prisma, request.organizationId),
      organizationId: request.organizationId,
      propertyScope: request.propertyScope,
    };
  }

  /** Every failed read is logged with what failed and why. */
  private unavailable(what: string, error: unknown): { kind: 'unavailable'; reason: string } {
    const reason = error instanceof Error ? error.message : String(error);
    this.logger.error(`${what} failed: ${reason}`, error instanceof Error ? error.stack : undefined);
    return { kind: 'unavailable', reason };
  }
}

/** A letter to someone, or one tenant's account: the request needs exactly one person. */
function isAboutOneResident(plan: DataPlan, dataset: KitDataset): boolean {
  return plan.shape === 'letter' || dataset.id === 'resident_account';
}

function datasetParams(
  params: Record<string, unknown> | null | undefined,
  residents: readonly KitResident[],
  property: PropertyOption | null,
): Record<string, unknown> {
  const kept = Object.fromEntries(
    Object.entries(params ?? {}).filter(([key]) => !(KIT_ONLY_PARAMS as readonly string[]).includes(key)),
  );
  return {
    ...kept,
    ...(residents.length > 0 ? { residentIds: residents.map((resident) => resident.id) } : {}),
    ...(property ? { propertyId: property.id } : {}),
  };
}

/**
 * The filters as applied, the property by name. A dataset that cannot narrow
 * to a property never says it did, so its rows read as every property.
 */
function namedProperty(applied: string[], property: PropertyOption | null): string[] {
  return property ? applied.map((phrase) => (phrase === ONE_PROPERTY_PHRASE ? property.name : phrase)) : applied;
}

function searchOf(params: Record<string, unknown> | null | undefined): string | null {
  return textParam(params, 'search');
}

function textParam(params: Record<string, unknown> | null | undefined, key: string): string | null {
  const value = params?.[key];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
