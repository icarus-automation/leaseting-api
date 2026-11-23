import { Readable } from 'node:stream';
import { crc32 } from 'node:zlib';

import { BadGatewayException, BadRequestException, NotFoundException } from '@nestjs/common';
import sharp from 'sharp';

import { R2StorageService } from '../storage/r2-storage.service';
import { MediaDeliveryService, type LoadedMedia } from './media-delivery.service';
import { MediaVariantService } from './media-variant.service';

class MemoryR2 {
  readonly objects = new Map<string, { buffer: Buffer; contentType: string }>();
  readonly getObjectKeys: string[] = [];

  put(key: string, buffer: Buffer, contentType: string): void {
    this.objects.set(key, { buffer, contentType });
  }

  getObject(key: string) {
    this.getObjectKeys.push(key);
    const obj = this.objects.get(key);
    if (!obj) return Promise.resolve(null);
    return Promise.resolve({
      stream: Readable.from(obj.buffer),
      contentType: obj.contentType,
      contentLength: obj.buffer.length,
    });
  }

  putObjectIfMissing(key: string, body: Buffer, contentType: string): Promise<void> {
    if (!this.objects.has(key)) this.objects.set(key, { buffer: body, contentType });
    return Promise.resolve();
  }
}

async function jpeg(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: { r: 180, g: 70, b: 40 } },
  })
    .jpeg({ quality: 90 })
    .toBuffer();
}

async function png(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: { r: 40, g: 90, b: 160 } },
  })
    .png()
    .toBuffer();
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const typeBuf = Buffer.from(type);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])));
  return Buffer.concat([length, typeBuf, data, crc]);
}

function pngWithSize(width: number, height: number): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([signature, pngChunk('IHDR', ihdr), pngChunk('IEND', Buffer.alloc(0))]);
}

async function bodyOf(media: LoadedMedia): Promise<Buffer> {
  if (Buffer.isBuffer(media.body)) return media.body;
  const chunks: Buffer[] = [];
  for await (const chunk of media.body as AsyncIterable<Buffer | string>) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

describe('MediaDeliveryService', () => {
  const storage = new MemoryR2();
  const delivery = new MediaDeliveryService(
    storage as unknown as R2StorageService,
    new MediaVariantService(storage as unknown as R2StorageService),
  );

  beforeEach(() => {
    storage.objects.clear();
    storage.getObjectKeys.length = 0;
  });

  it('404s private prefixes with v before touching R2', async () => {
    await expect(delivery.loadMedia('payment-proofs/secret.png', 'thumb')).rejects.toBeInstanceOf(NotFoundException);
    await expect(delivery.loadMedia('maintenance-request-photos/home.jpg', 'map')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(delivery.loadMedia('resident-documents/secret.pdf')).rejects.toBeInstanceOf(NotFoundException);
    expect(storage.getObjectKeys).toEqual([]);
  });

  it('400s map on properties/', async () => {
    storage.put('properties/house.jpg', await jpeg(80, 60), 'image/jpeg');

    await expect(delivery.loadMedia('properties/house.jpg', 'map')).rejects.toBeInstanceOf(BadRequestException);
    expect(storage.getObjectKeys).toEqual([]);
  });

  it('returns a webp map on floor-plans/ with longest side at most 2048', async () => {
    const key = 'floor-plans/550e8400-e29b-41d4-a716-446655440000.png';
    storage.put(key, await png(3000, 1500), 'image/png');

    const media = await delivery.loadMedia(key, 'map');
    const body = await bodyOf(media);
    const meta = await sharp(body).metadata();

    expect(media.contentType).toBe('image/webp');
    expect(media.cacheControl).toBe('public, max-age=31536000, immutable');
    expect(meta.format).toBe('webp');
    expect(Math.max(meta.width ?? 0, meta.height ?? 0)).toBe(2048);
    expect(storage.objects.has('floor-plans/550e8400-e29b-41d4-a716-446655440000.map.r1.webp')).toBe(true);
  });

  it('does not enlarge a small original for thumb', async () => {
    const key = 'properties/550e8400-e29b-41d4-a716-446655440000.jpg';
    storage.put(key, await jpeg(50, 40), 'image/jpeg');

    const media = await delivery.loadMedia(key, 'thumb');
    const meta = await sharp(await bodyOf(media)).metadata();

    expect(meta.format).toBe('webp');
    expect(meta.width).toBe(50);
    expect(meta.height).toBe(40);
  });

  it('does not fall back to the original bytes when transform fails', async () => {
    const key = 'properties/550e8400-e29b-41d4-a716-446655440000.jpg';
    const original = Buffer.from('not-an-image');
    storage.put(key, original, 'image/jpeg');

    await expect(delivery.loadMedia(key, 'thumb')).rejects.toBeInstanceOf(BadGatewayException);
    expect(storage.objects.get(key)?.buffer.equals(original)).toBe(true);
    expect(storage.objects.has('properties/550e8400-e29b-41d4-a716-446655440000.thumb.r1.webp')).toBe(false);
  });

  it('fails closed on a pixel-bomb PNG instead of serving the original', async () => {
    const key = 'floor-plans/550e8400-e29b-41d4-a716-446655440000.png';
    const bomb = pngWithSize(20_000, 20_000);
    storage.put(key, bomb, 'image/png');

    await expect(delivery.loadMedia(key, 'map')).rejects.toBeInstanceOf(BadGatewayException);
    expect(storage.objects.get(key)?.buffer.equals(bomb)).toBe(true);
    expect(storage.objects.has('floor-plans/550e8400-e29b-41d4-a716-446655440000.map.r1.webp')).toBe(false);
  });

  it('serves ?v=thumb from a historical-shaped key', async () => {
    const key = 'properties/a1b2c3d4-e5f6-7890-abcd-ef1234567890.jpg';
    storage.put(key, await jpeg(400, 300), 'image/jpeg');

    const media = await delivery.loadMedia(key, 'thumb');
    const meta = await sharp(await bodyOf(media)).metadata();

    expect(media.contentType).toBe('image/webp');
    expect(meta.format).toBe('webp');
    expect(Math.max(meta.width ?? 0, meta.height ?? 0)).toBe(240);
  });

  it('streams the original when v is omitted', async () => {
    const key = 'residents/portrait.png';
    const original = await png(32, 32);
    storage.put(key, original, 'image/png');

    const media = await delivery.loadMedia(key);
    expect(media.contentType).toBe('image/png');
    expect(Buffer.isBuffer(media.body)).toBe(false);
    expect((await bodyOf(media)).equals(original)).toBe(true);
  });
});
