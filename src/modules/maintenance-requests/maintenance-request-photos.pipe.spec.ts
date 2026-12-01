import { FileTypeValidator, MaxFileSizeValidator } from '@nestjs/common';

import { MAX_PROOF_IMAGE_SIZE_BYTES } from '../../common/pipes/proof-image-upload.pipe';
import { buildMaintenanceRequestPhotosPipe } from './maintenance-request-photos.pipe';

describe('buildMaintenanceRequestPhotosPipe', () => {
  const validators = buildMaintenanceRequestPhotosPipe().getValidators();
  const declaredType = validators[2];

  function declared(mimetype: string): Express.Multer.File {
    return { mimetype, size: 12 } as Express.Multer.File;
  }

  it('caps each photo at the payment proof size and checks the bytes', () => {
    expect(validators[0]).toBeInstanceOf(MaxFileSizeValidator);
    expect(validators[0].isValid(declared('image/png'))).toBe(true);
    expect(validators[0].isValid({ ...declared('image/png'), size: MAX_PROOF_IMAGE_SIZE_BYTES + 1 })).toBe(false);
    expect(validators[1]).toBeInstanceOf(FileTypeValidator);
  });

  it('accepts a declared jpeg, png or webp type', async () => {
    for (const type of ['image/jpeg', 'image/png', 'image/webp']) {
      await expect(declaredType.isValid(declared(type))).resolves.toBe(true);
    }
  });

  it('says which files are allowed, and how large', () => {
    expect(validators[0].buildErrorMessage(declared('image/png'))).toBe('Each photo must be 10 MB or less.');
    for (const validator of validators.slice(1)) {
      expect(validator.buildErrorMessage(declared('video/mp4'))).toBe('Photos must be JPG, PNG, or WebP images.');
    }
  });

  it('refuses a declared type that would be served back as something other than an image', async () => {
    for (const type of ['text/html', 'image/svg+xml', 'application/octet-stream', 'video/mp4', 'application/pdf']) {
      await expect(declaredType.isValid(declared(type))).resolves.toBe(false);
    }
  });
});
