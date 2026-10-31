import { BadGatewayException, Injectable, NotFoundException } from '@nestjs/common';
import type { Readable } from 'node:stream';
import sharp from 'sharp';

import { R2StorageService } from '../storage/r2-storage.service';
import { SOURCE_MAX_PIXELS } from './constrain-source-image';
import { derivedKeyFor, type VariantSpec } from './media-registry';

const SOURCE_MAX_TRANSFORM_BYTES = 12 * 1024 * 1024;

@Injectable()
export class MediaVariantService {
  private readonly inflight = new Map<string, Promise<Buffer>>();

  constructor(private readonly storage: R2StorageService) {}

  async ensureVariant(sourceKey: string, spec: VariantSpec): Promise<Buffer> {
    const derivedKey = derivedKeyFor(sourceKey, spec.name);
    const pending = this.inflight.get(derivedKey);
    if (pending) return pending;

    const work = this.buildVariant(sourceKey, spec, derivedKey).finally(() => {
      this.inflight.delete(derivedKey);
    });
    this.inflight.set(derivedKey, work);
    return work;
  }

  private async buildVariant(sourceKey: string, spec: VariantSpec, derivedKey: string): Promise<Buffer> {
    const cached = await this.storage.getObject(derivedKey);
    if (cached) return bufferFromStream(cached.stream, SOURCE_MAX_TRANSFORM_BYTES);

    const source = await this.storage.getObject(sourceKey);
    if (!source) throw new NotFoundException('File not found');
    if (source.contentLength > SOURCE_MAX_TRANSFORM_BYTES) {
      throw new BadGatewayException('Image too large to transform');
    }

    const input = await bufferFromStream(source.stream, SOURCE_MAX_TRANSFORM_BYTES);
    let output: Buffer;
    try {
      output = await sharp(input, { failOn: 'error', limitInputPixels: SOURCE_MAX_PIXELS })
        .rotate()
        .resize({
          width: spec.maxEdge,
          height: spec.maxEdge,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .webp({
          quality: spec.encode.quality,
          nearLossless: spec.encode.nearLossless,
        })
        .toBuffer();
    } catch {
      throw new BadGatewayException('Image transform failed');
    }

    await this.storage.putObjectIfMissing(derivedKey, output, 'image/webp');
    return output;
  }
}

async function bufferFromStream(stream: Readable, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream as AsyncIterable<Buffer | string>) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      stream.destroy();
      throw new BadGatewayException('Image too large to transform');
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}
