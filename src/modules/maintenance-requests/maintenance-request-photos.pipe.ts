import { FileTypeValidator, MaxFileSizeValidator, ParseFilePipe } from '@nestjs/common';

import {
  ALLOWED_PROOF_IMAGE_MIME_TYPES,
  MAX_PROOF_IMAGE_SIZE_BYTES,
} from '../../common/pipes/proof-image-upload.pipe';

const IMAGES_ONLY = 'Photos must be JPG, PNG, or WebP images.';

export function buildMaintenanceRequestPhotosPipe(): ParseFilePipe {
  return new ParseFilePipe({
    fileIsRequired: false,
    validators: [
      new MaxFileSizeValidator({ maxSize: MAX_PROOF_IMAGE_SIZE_BYTES, errorMessage: 'Each photo must be 10 MB or less.' }),
      new FileTypeValidator({ fileType: ALLOWED_PROOF_IMAGE_MIME_TYPES, errorMessage: IMAGES_ONLY }),
      new FileTypeValidator({
        fileType: ALLOWED_PROOF_IMAGE_MIME_TYPES,
        skipMagicNumbersValidation: true,
        errorMessage: IMAGES_ONLY,
      }),
    ],
  });
}
