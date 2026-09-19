import { Readable } from 'node:stream';
import { crc32 } from 'node:zlib';

import { BadRequestException } from '@nestjs/common';
import sharp from 'sharp';

import { constrainSourceImage } from './constrain-source-image';

function multerFile(buffer: Buffer, originalname: string, mimetype: string): Express.Multer.File {
  return {
    fieldname: 'image',
    originalname,
    encoding: '7bit',
    mimetype,
    size: buffer.length,
    buffer,
    destination: '',
    filename: '',
    path: '',
    stream: Readable.from(buffer),
  };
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

describe('constrainSourceImage', () => {
  it('resizes the long edge to 2400 and does not enlarge a small image', async () => {
    const large = await sharp({
      create: { width: 3000, height: 1000, channels: 3, background: { r: 200, g: 10, b: 10 } },
    })
      .jpeg()
      .toBuffer();
    const small = await sharp({
      create: { width: 80, height: 50, channels: 3, background: { r: 10, g: 200, b: 10 } },
    })
      .png()
      .toBuffer();

    const largeOut = await sharp(
      (await constrainSourceImage(multerFile(large, 'wide.jpg', 'image/jpeg'))).buffer,
    ).metadata();
    const smallOut = await sharp(
      (await constrainSourceImage(multerFile(small, 'tiny.png', 'image/png'))).buffer,
    ).metadata();

    expect(largeOut.width).toBe(2400);
    expect(largeOut.height).toBe(800);
    expect(smallOut.width).toBe(80);
    expect(smallOut.height).toBe(50);
  });

  it('rotates according to EXIF orientation', async () => {
    const buffer = await sharp({
      create: { width: 80, height: 40, channels: 3, background: { r: 10, g: 10, b: 200 } },
    })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();

    const out = await sharp(
      (await constrainSourceImage(multerFile(buffer, 'rotated.jpg', 'image/jpeg'))).buffer,
    ).metadata();

    expect(out.width).toBe(40);
    expect(out.height).toBe(80);
  });

  it('rejects a decoded format other than jpeg, png, or webp', async () => {
    const gif = await sharp({
      create: { width: 8, height: 8, channels: 3, background: { r: 0, g: 0, b: 0 } },
    })
      .gif()
      .toBuffer();

    await expect(constrainSourceImage(multerFile(gif, 'x.gif', 'image/gif'))).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('fails closed on a pixel-bomb PNG', async () => {
    const bomb = pngWithSize(20_000, 20_000);
    await expect(constrainSourceImage(multerFile(bomb, 'bomb.png', 'image/png'))).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
