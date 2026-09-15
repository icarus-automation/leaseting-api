import { FileTypeValidator, MaxFileSizeValidator, ParseFilePipe } from '@nestjs/common';

import {
  ALLOWED_PROOF_IMAGE_MIME_TYPES,
  MAX_PROOF_IMAGE_SIZE_BYTES,
} from '../../common/pipes/proof-image-upload.pipe';

/**
 * Optional request photos: the same formats and 10 MB cap as payment proof
 * images, validated per file.
 *
 * The type is checked twice on purpose. The first check reads the bytes. The
 * second reads the type the client declared, because R2 stores that value and
 * the photo routes serve it back as Content-Type: real PNG bytes declared as
 * text/html would otherwise come back as a page on the API origin.
 */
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
