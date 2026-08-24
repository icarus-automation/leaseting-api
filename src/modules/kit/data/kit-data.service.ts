import { Injectable, Logger } from '@nestjs/common';

import { AiService } from '../../../core/ai/ai.service';
import { ChatMessage } from '../../../core/ai/ai.types';
import { PrismaService } from '../../../core/database/prisma.service';
import { withTenantContext } from '../../../core/database/tenant-context';
import { toDateOnly } from '../../reports/report-format.util';
import { DataPlan, DocumentShape, dataPlanSchema, describePlan, planPrompt } from './data-plan';
import { findDataset } from './dataset-catalog';
import type { DatasetResult } from './dataset.types';

/**
 * A routing decision is a few dozen tokens of JSON. The ceiling is generous
 * next to that because the failure it guards against is silent: a reply cut
 * off mid-object parses as nothing at all, and the turn then looks exactly
 * like one that needed no records.
 */
const PLAN_MAX_TOKENS = 400;
const PLAN_TIMEOUT_MS = 30_000;

export interface ReadRequest {
  organizationId: string;
  /** What the user actually asked for, trigger stripped. */
  instruction: string;
  /** Earlier turns — "now show me the archived ones" has to resolve. */
  history: ChatMessage[];
  limit: number;
}

/**
 * What a lookup concluded.
 *
 * The four cases are kept apart because callers owe the user a different
 * answer for each, and collapsing any two of them produces a specific bad
 * outcome:
 *
 * - `records` — rows to work from. Zero rows is still this case when nothing
 *   was named: "no one is overdue" is a finding, and a document may say so.
 * - `no_match` — a *named* thing was looked up and does not exist. Separate
 *   from an empty list because the honest answers differ: "nobody owes you
 *   anything" versus "there is no Felix Angular here, check the spelling".
 * - `no_records_needed` — the question does not touch their data at all.
 * - `off_topic` — not Kit's subject. Refuse before spending a completion.
 * - `unavailable` — we could not find out. Distinct from `no_records_needed`
 *   for one reason: merging them is what let a failed lookup produce a blank
 *   fill-in-yourself spreadsheet that read as a finished deliverable.
 *
 * The two that can go on to build a file carry `shape`: what kind of document
 * was asked for, which is what fixes the format instead of leaving it to the
 * model that writes the document. Null on a turn that wanted no file — which
 * is most of them.
 */
export type KitReadOutcome =
  | { kind: 'records'; result: DatasetResult; shape: DocumentShape | null }
  | { kind: 'no_match'; search: string }
  | { kind: 'no_records_needed'; shape: DocumentShape | null }
  | { kind: 'off_topic' }
  | { kind: 'unavailable'; reason: string };

/**
 * Kit's read access to the organization's own records.
 *
 * Read-only by construction, and meant to stay that way: every dataset in the
 * catalog is a query, there is no path from here to a write, and the model
 * never supplies the organization id — it comes from the session and is passed
 * down explicitly. That last point is the tenant boundary. A tool argument the
 * model could fill in would make prompt injection a cross-tenant read.
 *
 * A singleton rather than request-scoped: document generation outlives the
 * request that started it, so by the time the model answers there is no
 * session left to derive a tenant from.
 */
@Injectable()
export class KitDataService {
  private readonly logger = new Logger(KitDataService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ai: AiService,
  ) {}

  async read(request: ReadRequest): Promise<KitReadOutcome> {
    if (!this.ai.isConfigured('router')) {
      return { kind: 'unavailable', reason: 'router not configured' };
    }

    const routed = await this.route(request);
    if (!routed.ok) return { kind: 'unavailable', reason: routed.reason };

    const plan = routed.plan;
    if (plan.topic === 'off_topic') return { kind: 'off_topic' };

    const shape = plan.shape ?? null;

    const dataset = findDataset(plan.dataset);
    if (!dataset) return { kind: 'no_records_needed', shape };

    try {
      const client = withTenantContext(this.prisma, request.organizationId);
      // One past the cap, so a list that ends exactly on it can be told apart
      // from one that was cut short. Reporting a full page as complete is the
      // failure that quietly turns a partial chase list into "everyone".
      const { rows, applied } = await dataset.run(client, plan.params ?? {}, request.limit + 1);

      // Nothing matched a name the user supplied: the name is the finding, not
      // the empty list. Answering "no outstanding balances" to a misspelled
      // tenant is how Kit ends up confidently describing a person who is right
      // there on the Tenants screen.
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

  /** The routing call, with its failure kept as a value rather than an escape. */
  private async route(
    request: ReadRequest,
  ): Promise<{ ok: true; plan: DataPlan } | { ok: false; reason: string }> {
    try {
      const plan = await this.ai.object({
        role: 'router',
        organizationId: request.organizationId,
        system: planPrompt(toDateOnly(new Date())),
        messages: [...request.history, { role: 'user', content: request.instruction }],
        schema: dataPlanSchema,
        maxOutputTokens: PLAN_MAX_TOKENS,
        timeoutMs: PLAN_TIMEOUT_MS,
        // Routing is a classification, not a composition. Nothing about this
        // job improves with sampling variety, and a scope guard that changes
        // its mind between identical requests is not a guard.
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

/** The name the router searched on, when it searched on one. */
function searchOf(params: Record<string, unknown> | null | undefined): string | null {
  const value = params?.search;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
