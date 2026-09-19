import { Injectable } from '@nestjs/common';

import type { GridReferences } from './grid-query.types';

export const REFERENCES_TTL_MS = 60_000;

const MAX_ORGANIZATIONS = 200;

interface CacheEntry {
  references: GridReferences;
  expiresAt: number;
}

@Injectable()
export class GridReferenceCacheService {
  private readonly entries = new Map<string, CacheEntry>();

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
