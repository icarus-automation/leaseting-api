import { convertSourceImage } from './constrain-source-image';

/**
 * The most pixels a QR image keeps across its shorter side: a phone screenshot's width, so one
 * is stored pixel for pixel. The longer side is left alone, because fitting a tall screenshot
 * into a square would shrink the code in it.
 */
export const QR_MAX_SHORT_SIDE = 1080;

/** Enough for black, white and a wallet's brand colors, with hard edges between them. */
const QR_PALETTE_COLORS = 16;
const QR_PHOTO_QUALITY = 85;

/**
 * Makes an uploaded payment QR light to load and still easy to scan. A screenshot or an exported
 * code is flat color, which a small palette stores exactly where it matters. A photo of a printed
 * code is not, and comes out smaller as a JPEG. Both are tried and the smaller one is kept.
 */
export async function optimizeQrImage(file: Express.Multer.File): Promise<Express.Multer.File> {
  return convertSourceImage(file.buffer, async (image) => {
    const source = image
      .rotate()
      // Black modules on a transparent background disappear in a dark viewer.
      .flatten({ background: '#ffffff' })
      .resize({ width: QR_MAX_SHORT_SIDE, height: QR_MAX_SHORT_SIDE, fit: 'outside', withoutEnlargement: true });

    const [graphic, photo] = await Promise.all([
      // No dithering: its scattered pixels blur the edge of a module.
      source.clone().png({ palette: true, colours: QR_PALETTE_COLORS, dither: 0, effort: 10 }).toBuffer(),
      // 4:4:4 keeps full color resolution, so a colored code does not smear into its background.
      source.clone().jpeg({ quality: QR_PHOTO_QUALITY, chromaSubsampling: '4:4:4', mozjpeg: true }).toBuffer(),
    ]);

    return graphic.length <= photo.length
      ? { ...file, buffer: graphic, size: graphic.length, mimetype: 'image/png', originalname: 'qr.png' }
      : { ...file, buffer: photo, size: photo.length, mimetype: 'image/jpeg', originalname: 'qr.jpg' };
  });
}
