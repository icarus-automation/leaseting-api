import { Injectable, Logger } from '@nestjs/common';

import { AiService } from '../../../core/ai/ai.service';
import { ChatMessage } from '../../../core/ai/ai.types';
import type { PropertyScope } from '../../../core/auth/property-scope';
import { PrismaService } from '../../../core/database/prisma.service';
import { withTenantContext } from '../../../core/database/tenant-context';
import { toDateOnly } from '../../reports/report-format.util';
import { DataPlan, DocumentShape, dataPlanSchema, describePlan, planPrompt } from './data-plan';
import { findDataset } from './dataset-catalog';
import type { DatasetResult } from './dataset.types';

const PLAN_MAX_TOKENS = 400;
const PLAN_TIMEOUT_MS = 30_000;

export interface PlanRequest {
  organizationId: string;
  instruction: string;
  history: ChatMessage[];
}

export interface ReadRequest extends PlanRequest {
  limit: number;
  plan?: DataPlan;
  /** The asker's property limits; records outside them are never read. */
  propertyScope: PropertyScope;
}

export type KitReadOutcome =
  | { kind: 'records'; result: DatasetResult; shape: DocumentShape | null }
  | { kind: 'no_match'; search: string }
  | { kind: 'no_records_needed'; shape: DocumentShape | null }
  | { kind: 'off_topic' }
  | { kind: 'unavailable'; reason: string };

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
    if (!routed.ok) return { kind: 'unavailable', reason: routed.reason };

    const plan = routed.plan;
    if (plan.topic === 'off_topic') return { kind: 'off_topic' };

    const shape = plan.shape ?? null;

    const dataset = findDataset(plan.dataset);
    if (!dataset) return { kind: 'no_records_needed', shape };

    try {
      const context = {
        client: withTenantContext(this.prisma, request.organizationId),
        organizationId: request.organizationId,
        propertyScope: request.propertyScope,
      };
      const { rows, applied } = await dataset.run(context, plan.params ?? {}, request.limit + 1);

      const search = searchOf(plan.params);
      if (rows.length === 0 && search) return { kind: 'no_match', search };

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
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Kit dataset "${dataset.id}" failed: ${reason}`);
      return { kind: 'unavailable', reason };
    }
  }

  async plan(request: PlanRequest): Promise<KitPlanOutcome> {
    if (!this.ai.isConfigured('router')) {
      return { ok: false, reason: 'router not configured' };
    }

    try {
      const plan = await this.ai.object({
        role: 'router',
        organizationId: request.organizationId,
        system: planPrompt(toDateOnly(new Date())),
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
}

function searchOf(params: Record<string, unknown> | null | undefined): string | null {
  const value = params?.search;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
