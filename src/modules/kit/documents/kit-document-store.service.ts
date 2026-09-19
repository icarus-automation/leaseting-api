import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';

export const DOCUMENT_TTL_MS = 30 * 60 * 1000;
export const MAX_DOCUMENT_BYTES = 12 * 1024 * 1024;

const MAX_ENTRIES = 40;
const MAX_TOTAL_BYTES = 96 * 1024 * 1024;
const SWEEP_INTERVAL_MS = 60_000;

interface StoredDocument {
  bytes: Buffer;
  fileName: string;
  contentType: string;
  userId: string;
  expiresAt: number;
}

@Injectable()
export class KitDocumentStoreService {
  private readonly logger = new Logger(KitDocumentStoreService.name);
  private readonly documents = new Map<string, StoredDocument>();
  private totalBytes = 0;

  storeDocument(id: string, document: Omit<StoredDocument, 'expiresAt'>): Date {
    this.removeDocument(id);

    const expiresAt = Date.now() + DOCUMENT_TTL_MS;
    this.documents.set(id, { ...document, expiresAt });
    this.totalBytes += document.bytes.byteLength;
    this.evictUntilWithinCaps();

    return new Date(expiresAt);
  }

  readDocument(id: string, userId: string): StoredDocument | null {
    const document = this.documents.get(id);
    if (!document) return null;
    if (document.userId !== userId) return null;
    if (document.expiresAt <= Date.now()) {
      this.removeDocument(id);
      return null;
    }
    return document;
  }

  removeDocument(id: string): void {
    const existing = this.documents.get(id);
    if (!existing) return;
    this.totalBytes -= existing.bytes.byteLength;
    this.documents.delete(id);
  }

  @Interval(SWEEP_INTERVAL_MS)
  sweep(): void {
    const now = Date.now();
    for (const [id, document] of this.documents) {
      if (document.expiresAt <= now) this.removeDocument(id);
    }
  }

  private evictUntilWithinCaps(): void {
    while (this.documents.size > MAX_ENTRIES || this.totalBytes > MAX_TOTAL_BYTES) {
      const oldest = this.documents.keys().next();
      if (oldest.done) return;
      this.logger.warn(`Document store at capacity — evicting ${oldest.value} early`);
      this.removeDocument(oldest.value);
    }
  }
}
