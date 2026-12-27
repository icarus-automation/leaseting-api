import { Readable } from 'node:stream';

import { BadRequestException } from '@nestjs/common';
import sharp from 'sharp';

import { QR_MAX_SHORT_SIDE, optimizeQrImage } from './optimize-qr-image';

const MODULES = 69;
const MODULE_PX = 9;
const MARGIN_PX = 120;
const CODE_PX = MODULES * MODULE_PX;

function multerFile(buffer: Buffer, originalname = 'qr.png', mimetype = 'image/png'): Express.Multer.File {
  return {
    fieldname: 'qrImage',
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

/** A fixed, irregular pattern as dense as a QR Ph code. */
const isDark = (column: number, row: number) => (column * 7 + row * 13 + ((column * row) % 5)) % 3 === 0;

/** A wallet screenshot in miniature: a code on a white card over a brand color. */
async function screenshot(background = '#dff5df'): Promise<Buffer> {
  const side = CODE_PX + MARGIN_PX * 2;
  const dark = Array.from({ length: MODULES * MODULES }, (_, index) => [index % MODULES, Math.floor(index / MODULES)])
    .filter(([column, row]) => isDark(column, row))
    .map(([column, row]) => `<rect x="${column * MODULE_PX}" y="${row * MODULE_PX}" width="${MODULE_PX}" height="${MODULE_PX}"/>`)
    .join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${side}" height="${side}">
    <rect width="${side}" height="${side}" fill="${background}"/>
    <g transform="translate(${MARGIN_PX},${MARGIN_PX})">
      ${background === 'none' ? '' : `<rect width="${CODE_PX}" height="${CODE_PX}" fill="#fff"/>`}
      <g shape-rendering="crispEdges">${dark}</g>
    </g>
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

/** The most a pixel of any module strays from pure black or white, 0 to 255. */
async function worstModuleError(image: Buffer): Promise<number> {
  const { data, info } = await sharp(image).removeAlpha().greyscale().raw().toBuffer({ resolveWithObject: true });
  let worst = 0;
  for (let y = 0; y < CODE_PX; y += 1) {
    for (let x = 0; x < CODE_PX; x += 1) {
      const expected = isDark(Math.floor(x / MODULE_PX), Math.floor(y / MODULE_PX)) ? 0 : 255;
      const actual = data[((y + MARGIN_PX) * info.width + x + MARGIN_PX) * info.channels];
      worst = Math.max(worst, Math.abs(actual - expected));
    }
  }
  return worst;
}

describe('optimizeQrImage', () => {
  it('stores a screenshot far smaller, with every pixel of the code still black or white', async () => {
    const uploaded = await sharp(await screenshot()).png({ compressionLevel: 0 }).toBuffer();
    const stored = await optimizeQrImage(multerFile(uploaded, 'Screenshot.PNG'));

    expect(stored).toMatchObject({ mimetype: 'image/png', originalname: 'qr.png', size: stored.buffer.length });
    expect(stored.size).toBeLessThan(uploaded.length / 10);
    expect(await worstModuleError(stored.buffer)).toBeLessThanOrEqual(2);
  });

  it('keeps the width of a tall phone screenshot, so the code in it does not shrink', async () => {
    const tall = await sharp({ create: { width: 1080, height: 2400, channels: 3, background: '#fff' } }).png().toBuffer();

    const { width, height } = await sharp((await optimizeQrImage(multerFile(tall))).buffer).metadata();
    expect([width, height]).toEqual([1080, 2400]);
  });

  it('shrinks a camera photo by its shorter side, and stores it as a JPEG', async () => {
    const noise = { type: 'gaussian' as const, mean: 128, sigma: 40 };
    const photo = await sharp({ create: { width: 3024, height: 4032, channels: 3, background: '#888', noise } })
      .jpeg()
      .toBuffer();

    const stored = await optimizeQrImage(multerFile(photo, 'IMG_1.jpeg', 'image/jpeg'));
    const { format, width, height } = await sharp(stored.buffer).metadata();
    expect(stored).toMatchObject({ mimetype: 'image/jpeg', originalname: 'qr.jpg' });
    expect([format, width, height]).toEqual(['jpeg', QR_MAX_SHORT_SIDE, 1440]);
  });

  it('puts a transparent code on white', async () => {
    const stored = await optimizeQrImage(multerFile(await screenshot('none')));

    expect((await sharp(stored.buffer).metadata()).hasAlpha).toBe(false);
    expect(await worstModuleError(stored.buffer)).toBeLessThanOrEqual(2);
  });

  it('never enlarges a small code', async () => {
    const small = await sharp({ create: { width: 200, height: 200, channels: 3, background: '#fff' } }).png().toBuffer();

    expect((await sharp((await optimizeQrImage(multerFile(small))).buffer).metadata()).width).toBe(200);
  });

  it('rejects a file that is not an image', async () => {
    await expect(optimizeQrImage(multerFile(Buffer.from('not an image')))).rejects.toBeInstanceOf(BadRequestException);
  });
});
