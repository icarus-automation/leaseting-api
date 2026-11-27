import { pipeline } from 'node:stream/promises';

import { NotFoundException } from '@nestjs/common';
import type { Response } from 'express';

import { R2StorageService } from '../../core/storage/r2-storage.service';

export const PRIVATE_OBJECT_CACHE = 'private, no-store';

export const PRIVATE_MEDIA_PREFIXES = [
  'payment-proofs/',
  'payment-receipts/',
  'payment-destination-qr/',
  'maintenance-request-photos/',
  'resident-documents/',
] as const;

export function isPrivateMediaKey(key: string): boolean {
  return PRIVATE_MEDIA_PREFIXES.some((prefix) => key.startsWith(prefix));
}

/**
 * Pipes a private object to the response. A missing object is a 404, and
 * `headers` (such as Content-Disposition) are set only once the object exists.
 */
export async function streamPrivateObject(
  storage: R2StorageService,
  key: string,
  res: Response,
  headers: Record<string, string> = {},
): Promise<void> {
  const obj = await storage.getObject(key);
  if (!obj) throw new NotFoundException('File not found');

  res.set({
    'Content-Type': obj.contentType,
    'Content-Length': obj.contentLength.toString(),
    'Cache-Control': PRIVATE_OBJECT_CACHE,
    ...headers,
  });
  await pipeline(obj.stream, res);
}
