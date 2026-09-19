import { BadRequestException } from '@nestjs/common';
import sharp from 'sharp';

import { MAX_IMAGE_SIZE_BYTES } from '../../common/pipes/image-upload.pipe';

export const SOURCE_MAX_EDGE = 2400;
export const SOURCE_MAX_PIXELS = 40_000_000;
const ALLOWED_FORMATS = new Set(['jpeg', 'png', 'webp']);

export async function constrainSourceImage(file: Express.Multer.File): Promise<Express.Multer.File> {
  try {
    const metadata = await sharp(file.buffer, {
      limitInputPixels: SOURCE_MAX_PIXELS,
      failOn: 'error',
    }).metadata();

    if (!metadata.format || !ALLOWED_FORMATS.has(metadata.format)) {
      throw new BadRequestException('Image must be a JPEG, PNG, or WebP file');
    }
    if ((metadata.pages ?? 1) > 1) {
      throw new BadRequestException('Multi-page images are not allowed');
    }
    if (!metadata.width || !metadata.height) {
      throw new BadRequestException('Invalid image file');
    }

    const output = await sharp(file.buffer, {
      limitInputPixels: SOURCE_MAX_PIXELS,
      failOn: 'error',
    })
      .rotate()
      .resize({
        width: SOURCE_MAX_EDGE,
        height: SOURCE_MAX_EDGE,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .toBuffer();

    if (output.length > MAX_IMAGE_SIZE_BYTES) {
      throw new BadRequestException('Image is too large after resizing');
    }

    return { ...file, buffer: output, size: output.length };
  } catch (error) {
    if (error instanceof BadRequestException) throw error;
    throw new BadRequestException('Invalid image file');
  }
}
