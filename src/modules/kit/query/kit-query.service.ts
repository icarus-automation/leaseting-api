import { Injectable, Logger } from '@nestjs/common';

import { dateOnlyToday } from '../../../common/utils/date.util';
import { AiService } from '../../../core/ai/ai.service';
import { PropertyScopeService } from '../../../core/auth/property-scope.service';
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

export type QuerySource = 'keywords' | 'model' | 'none';

export interface GridQueryResult {
  grid: GridId;
  filters: GridFilters;
  chips: FilterChip[];
  unresolved: string[];
  source: QuerySource;
}

/** A search box answer: short, but long enough for a model that thinks before it replies. */
const TIMEOUT_MS = 20_000;

const MAX_REFERENCE_PROPERTIES = 500;
const MAX_REFERENCE_CHARGES = 500;

@Injectable()
export class KitQueryService {
  private readonly logger = new Logger(KitQueryService.name);

  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly ai: AiService,
    private readonly referenceCache: GridReferenceCacheService,
    private readonly propertyScope: PropertyScopeService,
  ) {}

  async parseGridQuery(grid: GridId, text: string): Promise<GridQueryResult> {
    const grammar = gridGrammar(grid);
    const today = dateOnlyToday();
    const references = await this.loadReferences();

    const fast = fastParse(grid, text, references, today);
    if (fast.residue.length === 0 && Object.keys(fast.raw).length > 0) {
      return { grid, ...grammar.translate(fast.raw, references), source: 'keywords' };
    }

    if (!this.ai.isConfigured('filter')) {
      return this.buildPartialResult(grammar, fast.raw, references, fast.residue);
    }

    try {
      return await this.parseWithModel(grammar, text, references, today);
    } catch (error) {
      this.logger.warn(
        `Filter parse fell back to keywords: ${error instanceof Error ? error.message : String(error)}`,
      );
      return this.buildPartialResult(grammar, fast.raw, references, fast.residue);
    }
  }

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
      timeoutMs: TIMEOUT_MS,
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

  /** The properties a query may name: only the asker's own when they have property limits. */
  private async loadReferences(): Promise<GridReferences> {
    const scope = await this.propertyScope.resolve();
    const references = await this.loadOrganizationReferences();
    if (!scope.isLimited) return references;
    return { ...references, properties: references.properties.filter((property) => scope.includes(property.id)) };
  }

  private async loadOrganizationReferences(): Promise<GridReferences> {
    const organizationId = this.tenantPrisma.organizationId;
    const cached = this.referenceCache.getReferences(organizationId);
    if (cached) return cached;

    const [properties, charges] = await Promise.all([
      this.tenantPrisma.client.property.findMany({
        where: { isArchived: false },
        select: { id: true, name: true, city: true },
        orderBy: { name: 'asc' },
        take: MAX_REFERENCE_PROPERTIES,
      }),
      this.tenantPrisma.client.chargeItem.findMany({
        select: { name: true, systemKey: true },
        orderBy: { name: 'asc' },
        take: MAX_REFERENCE_CHARGES,
      }),
    ]);

    const references: GridReferences = { properties, charges };
    this.referenceCache.setReferences(organizationId, references);
    return references;
  }
}
