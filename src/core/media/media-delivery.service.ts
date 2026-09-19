import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { Readable } from 'node:stream';

import { R2StorageService } from '../storage/r2-storage.service';
import { MediaVariantService } from './media-variant.service';
import { resolveMediaTarget, VARIANT_CACHE_CONTROL } from './media-registry';

export type LoadedMedia = {
  contentType: string;
  contentLength: number;
  cacheControl: string;
  body: Buffer | Readable;
};

@Injectable()
export class MediaDeliveryService {
  constructor(
    private readonly storage: R2StorageService,
    private readonly variants: MediaVariantService,
  ) {}

  async loadMedia(key: string, variant?: string): Promise<LoadedMedia> {
    const target = resolveMediaTarget(key, variant);
    switch (target.kind) {
      case 'not-found':
        throw new NotFoundException('File not found');
      case 'bad-request':
        throw new BadRequestException(
          target.reason === 'unknown-variant' ? 'Unknown image variant' : 'Image variant not allowed',
        );
      case 'original': {
        const obj = await this.storage.getObject(target.key);
        if (!obj) throw new NotFoundException('File not found');
        return {
          contentType: obj.contentType,
          contentLength: obj.contentLength,
          cacheControl: VARIANT_CACHE_CONTROL,
          body: obj.stream,
        };
      }
      case 'variant': {
        const buffer = await this.variants.ensureVariant(target.sourceKey, target.spec);
        return {
          contentType: 'image/webp',
          contentLength: buffer.length,
          cacheControl: VARIANT_CACHE_CONTROL,
          body: buffer,
        };
      }
    }
  }
}
