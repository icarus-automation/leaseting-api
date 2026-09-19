import { FileTypeValidator, MaxFileSizeValidator, ParseFilePipe } from '@nestjs/common';

import {
  ALLOWED_PROOF_IMAGE_MIME_TYPES,
  MAX_PROOF_IMAGE_SIZE_BYTES,
} from '../../common/pipes/proof-image-upload.pipe';

export function buildMaintenanceRequestPhotosPipe(): ParseFilePipe {
  return new ParseFilePipe({
    fileIsRequired: false,
    validators: [
      new MaxFileSizeValidator({ maxSize: MAX_PROOF_IMAGE_SIZE_BYTES }),
      new FileTypeValidator({ fileType: ALLOWED_PROOF_IMAGE_MIME_TYPES }),
      new FileTypeValidator({ fileType: ALLOWED_PROOF_IMAGE_MIME_TYPES, skipMagicNumbersValidation: true }),
    ],
  });
}
