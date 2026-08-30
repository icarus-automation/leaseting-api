import { FileTypeValidator, MaxFileSizeValidator, ParseFilePipe } from '@nestjs/common';

export const MAX_PROOF_IMAGE_SIZE_BYTES = 10 * 1024 * 1024;
export const ALLOWED_PROOF_IMAGE_MIME_TYPES = /^image\/(png|jpe?g|webp)$/;

/** Required payment-proof image. PDF and SVG are rejected. */
export function buildProofImageUploadPipe(): ParseFilePipe {
  return new ParseFilePipe({
    fileIsRequired: true,
    validators: [
      new MaxFileSizeValidator({ maxSize: MAX_PROOF_IMAGE_SIZE_BYTES }),
      new FileTypeValidator({ fileType: ALLOWED_PROOF_IMAGE_MIME_TYPES }),
    ],
  });
}

/** Optional staff collection receipt. Same formats and size as tenant proof. */
export function buildOptionalProofImageUploadPipe(): ParseFilePipe {
  return new ParseFilePipe({
    fileIsRequired: false,
    validators: [
      new MaxFileSizeValidator({ maxSize: MAX_PROOF_IMAGE_SIZE_BYTES }),
      new FileTypeValidator({ fileType: ALLOWED_PROOF_IMAGE_MIME_TYPES }),
    ],
  });
}
