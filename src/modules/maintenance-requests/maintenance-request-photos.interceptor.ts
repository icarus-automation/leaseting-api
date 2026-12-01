import type { NestInterceptor, Type } from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';

import { MAX_PROOF_IMAGE_SIZE_BYTES } from '../../common/pipes/proof-image-upload.pipe';
import { MAX_MAINTENANCE_REQUEST_PHOTOS } from './maintenance-request.constants';

/**
 * One over the cap reaches the service, which answers with a readable 400.
 * Multer itself refuses anything past that.
 */
const PARSED_PHOTO_LIMIT = MAX_MAINTENANCE_REQUEST_PHOTOS + 1;

/** Reads the `photos` parts of a multipart body. A JSON body passes through with no photos. */
export function MaintenanceRequestPhotosInterceptor(): Type<NestInterceptor> {
  return FilesInterceptor('photos', PARSED_PHOTO_LIMIT, {
    limits: { files: PARSED_PHOTO_LIMIT, fileSize: MAX_PROOF_IMAGE_SIZE_BYTES },
  });
}
