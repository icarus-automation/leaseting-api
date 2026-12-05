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

const PLAN_MAX_TOKENS = 400;
const PLAN_TIMEOUT_MS = 30_000;

/** Params only Kit may set: the router names tenants in `search`, never by id. */
const RESIDENT_PARAMS = ['search', 'residentId', 'residentIds'] as const;

export const PARKING_ACCESS_DENIED = "You don't have access to parking data.";

export const MORNING_BRIEF_ACCESS_DENIED =
  "You don't have access to the morning brief, so I can't list what needs attention today. " +
  'An admin can add View morning brief to your role.';

/** What Kit says when the asker may not read `dataset`: every guarded dataset but one is parking. */
export function accessDeniedReply(dataset: string | null | undefined): string {
  return dataset === 'attention' ? MORNING_BRIEF_ACCESS_DENIED : PARKING_ACCESS_DENIED;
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
  | { kind: 'unavailable'; reason: string; dataset?: string };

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

    const target = await this.targetResidents(plan, request);
    if (target.kind !== 'residents') return target;
    const residents = dataset.byResident ? target.residents : [];

    try {
      if (FAILING_DATASETS.has(dataset.id)) throw new Error('failed on purpose (KIT_FAIL_DATASETS)');
      const { rows, applied } = await dataset.run(
        this.datasetContext(request),
        datasetParams(plan.params, residents),
        request.limit + 1,
      );

      const truncated = rows.length > request.limit;

      return {
        kind: 'records',
        result: {
          dataset,
          rows: truncated ? rows.slice(0, request.limit) : rows,
          truncated,
          applied,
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
        maxOutputTokens: PLAN_MAX_TOKENS,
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
): Record<string, unknown> {
  const kept = Object.fromEntries(
    Object.entries(params ?? {}).filter(([key]) => !(RESIDENT_PARAMS as readonly string[]).includes(key)),
  );
  return residents.length > 0 ? { ...kept, residentIds: residents.map((resident) => resident.id) } : kept;
}

function searchOf(params: Record<string, unknown> | null | undefined): string | null {
  const value = params?.search;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
