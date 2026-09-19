import { FileTypeValidator, MaxFileSizeValidator, ParseFilePipe } from '@nestjs/common';

export const MAX_DOCUMENT_SIZE_BYTES = 10 * 1024 * 1024;
export const ALLOWED_DOCUMENT_MIME_TYPES = /^(application\/pdf|image\/(png|jpe?g|webp))$/;

export function buildDocumentUploadPipe(): ParseFilePipe {
  return new ParseFilePipe({
    fileIsRequired: true,
    validators: [
      new MaxFileSizeValidator({ maxSize: MAX_DOCUMENT_SIZE_BYTES }),
      new FileTypeValidator({ fileType: ALLOWED_DOCUMENT_MIME_TYPES }),
    ],
  });
}

export function buildOptionalDocumentUploadPipe(): ParseFilePipe {
  return new ParseFilePipe({
    fileIsRequired: false,
    validators: [
      new MaxFileSizeValidator({ maxSize: MAX_DOCUMENT_SIZE_BYTES }),
      new FileTypeValidator({ fileType: ALLOWED_DOCUMENT_MIME_TYPES }),
    ],
  });
}
