import { Injectable } from '@nestjs/common';

import type { GridReferences } from './grid-query.types';

/**
 * How long a loaded property list is reused.
 *
 * Short on purpose. The list is read on every request to a bar people type
 * into, and property names change about once a quarter — re-reading the whole
 * table every time buys nothing but round-trips. A newly added property is
 * matchable within the minute.
 */
export const REFERENCES_TTL_MS = 60_000;

/**
 * A ceiling on how many organizations are held at once, so a busy box cannot
 * accumulate one entry per tenant forever. Oldest-first, like every other cap
 * in Kit: the list is cheap to rebuild and nothing depends on a hit.
 */
const MAX_ORGANIZATIONS = 200;

interface CacheEntry {
  references: GridReferences;
  expiresAt: number;
}

/**
 * The property lists the filter bar resolves names against, held briefly.
 *
 * A singleton rather than a field on {@link KitQueryService}: that service
 * injects the request-scoped tenant client, so Nest rebuilds it for every
 * request and a cache living on it would never see a second read. This one is
 * built once, and is keyed by organization because the lists are not shared.
 */
@Injectable()
export class GridReferenceCacheService {
  // Insertion-ordered, which is what makes the oldest entry cheap to find.
  private readonly entries = new Map<string, CacheEntry>();

  /** The cached list, or null when there is nothing fresh to give. */
  getReferences(organizationId: string): GridReferences | null {
    const entry = this.entries.get(organizationId);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      this.entries.delete(organizationId);
      return null;
    }
    return entry.references;
  }

  setReferences(organizationId: string, references: GridReferences): void {
    this.entries.delete(organizationId);
    this.entries.set(organizationId, { references, expiresAt: Date.now() + REFERENCES_TTL_MS });

    while (this.entries.size > MAX_ORGANIZATIONS) {
      const oldest = this.entries.keys().next();
      if (oldest.done) return;
      this.entries.delete(oldest.value);
    }
  }
}
