import { Injectable, Logger } from '@nestjs/common';

import { dateOnlyToday } from '../../../common/utils/date.util';
import { AiService } from '../../../core/ai/ai.service';
import { TenantPrismaService } from '../../../core/database/tenant-prisma.service';
import { iso } from './date-phrase.util';
import { fastParse } from './fast-path';
import { gridGrammar } from './grid-catalog';
import { filterPrompt } from './grid-query.prompt';
import type {
  FilterChip,
  GridFilters,
  GridGrammar,
  GridId,
  GridReferences,
} from './grid-query.types';
import { GridReferenceCacheService } from './grid-reference-cache.service';

/**
 * Where the filters came from. Surfaced to the client so the bar can say so —
 * a manager who can see that most of their searches never left the building
 * trusts the one that did.
 */
export type QuerySource = 'keywords' | 'model' | 'none';

export interface GridQueryResult {
  grid: GridId;
  /** Ready to append to the grid's request as a query string. */
  filters: GridFilters;
  /** The same filters, labelled for display and removable one by one. */
  chips: FilterChip[];
  /**
   * What was understood but could not be applied — an unknown property, a
   * filter this table does not have. Shown verbatim under the bar.
   *
   * Reported rather than swallowed because the alternative is a grid that
   * quietly answers a narrower question than the one asked, and there is
   * nothing on screen to reveal it.
   */
  unresolved: string[];
  source: QuerySource;
}

/** A model that has produced nothing usable will not do better on a retry. */
const MAX_OUTPUT_TOKENS = 400;
/** Someone is watching the table; a slow answer here is worse than none. */
const TIMEOUT_MS = 6_000;

/**
 * A ceiling on the property list, so one enormous portfolio cannot turn a
 * filter parse into an unbounded read. Well past any real organization; a
 * landlord with more properties than this is one whose names would not fit in
 * a prompt anyway, and the model still resolves what the keyword pass misses.
 */
const MAX_REFERENCE_PROPERTIES = 500;

/**
 * Turns a sentence typed over a table into that table's filters.
 *
 * Two layers, in order of cost. A keyword pass answers the shapes managers
 * actually type — "unpaid", "overdue water", "expiring next month", a surname
 * — for nothing and in no time, and it cannot invent a filter. Only what it
 * cannot fully account for reaches a model.
 *
 * Nothing here trusts the parse. Whatever comes back is validated against the
 * grid's own grammar, ids are resolved from names against real records, and
 * the result is handed to the client as labelled chips rather than applied
 * invisibly — so the manager reads what was understood before they read the
 * rows it produced.
 */
@Injectable()
export class KitQueryService {
  private readonly logger = new Logger(KitQueryService.name);

  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly ai: AiService,
    private readonly referenceCache: GridReferenceCacheService,
  ) {}

  async parseGridQuery(grid: GridId, text: string): Promise<GridQueryResult> {
    const grammar = gridGrammar(grid);
    const today = dateOnlyToday();
    const references = await this.loadReferences();

    const fast = fastParse(grid, text, references, today);
    if (fast.residue.length === 0 && Object.keys(fast.raw).length > 0) {
      return { grid, ...grammar.translate(fast.raw, references), source: 'keywords' };
    }

    // Without a configured model there is still a usable answer to give: the
    // filters the keyword pass did find, plus an honest note about the rest.
    if (!this.ai.isConfigured('filter')) {
      return this.buildPartialResult(grammar, fast.raw, references, fast.residue);
    }

    try {
      return await this.parseWithModel(grammar, text, references, today);
    } catch (error) {
      // A filter bar that throws is a search box that stops working. Falling
      // back to the keyword pass keeps it usable when the provider is down,
      // and the unresolved line says what was not understood.
      this.logger.warn(
        `Filter parse fell back to keywords: ${error instanceof Error ? error.message : String(error)}`,
      );
      return this.buildPartialResult(grammar, fast.raw, references, fast.residue);
    }
  }

  /**
   * The long tail, answered by a completion and then validated like any other
   * untrusted input — the grammar re-parses it, and names become ids only by
   * matching a real record.
   */
  private async parseWithModel(
    grammar: GridGrammar,
    text: string,
    references: GridReferences,
    today: Date,
  ): Promise<GridQueryResult> {
    const raw = await this.ai.object({
      role: 'filter',
      organizationId: this.tenantPrisma.organizationId,
      system: filterPrompt(grammar, iso(today)),
      messages: [{ role: 'user', content: text }],
      schema: grammar.schema,
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      timeoutMs: TIMEOUT_MS,
      // Filters are a lookup, not a composition. The same sentence must give
      // the same rows twice, or the grid is not a tool anyone can rely on.
      temperature: 0,
      describe: (value) => `${grammar.id}: ${JSON.stringify(value)}`,
    });

    const translated = grammar.translate(raw, references);
    if (Object.keys(translated.filters).length === 0) {
      return {
        grid: grammar.id,
        filters: {},
        chips: [],
        unresolved: [`nothing in "${text}" narrows this table`],
        source: 'none',
      };
    }
    return { grid: grammar.id, ...translated, source: 'model' };
  }

  /**
   * Whatever the keyword pass managed, with the words it could not place
   * reported back rather than dropped.
   */
  private buildPartialResult(
    grammar: GridGrammar,
    raw: Record<string, unknown>,
    references: GridReferences,
    residue: string[],
  ): GridQueryResult {
    const translated = grammar.translate(raw, references);
    const unresolved = [...translated.unresolved];
    if (residue.length > 0) unresolved.push(`could not read "${residue.join(' ')}"`);

    return {
      grid: grammar.id,
      ...translated,
      unresolved,
      source: Object.keys(translated.filters).length > 0 ? 'keywords' : 'none',
    };
  }

  /**
   * The records a name can be resolved against.
   *
   * Every organization's property list is small enough to read whole, and it
   * is the only reference either layer needs — tenants are matched by a
   * `contains` in the database rather than resolved here, so a misspelt name
   * narrows the grid instead of failing it.
   *
   * Cached briefly because this list is read on every request to a bar people
   * type into, and it changes about once a quarter.
   */
  private async loadReferences(): Promise<GridReferences> {
    const organizationId = this.tenantPrisma.organizationId;
    const cached = this.referenceCache.getReferences(organizationId);
    if (cached) return cached;

    const properties = await this.tenantPrisma.client.property.findMany({
      where: { isArchived: false },
      select: { id: true, name: true, city: true },
      orderBy: { name: 'asc' },
      take: MAX_REFERENCE_PROPERTIES,
    });

    const references: GridReferences = { properties };
    this.referenceCache.setReferences(organizationId, references);
    return references;
  }
}
