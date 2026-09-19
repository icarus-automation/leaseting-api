import { FileTypeValidator, MaxFileSizeValidator, ParseFilePipe } from '@nestjs/common';

export const MAX_IMAGE_SIZE_BYTES = 5 * 1024 * 1024;
export const ALLOWED_IMAGE_MIME_TYPES = /^image\/(png|jpe?g|webp)$/;

export function buildImageUploadPipe(): ParseFilePipe {
  return new ParseFilePipe({
    fileIsRequired: false,
    validators: [
      new MaxFileSizeValidator({ maxSize: MAX_IMAGE_SIZE_BYTES }),
      new FileTypeValidator({ fileType: ALLOWED_IMAGE_MIME_TYPES }),
    ],
  });
}
