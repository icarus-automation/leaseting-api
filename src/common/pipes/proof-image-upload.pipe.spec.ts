import { ALLOWED_PROOF_IMAGE_MIME_TYPES, MAX_PROOF_IMAGE_SIZE_BYTES } from './proof-image-upload.pipe';

describe('proof image upload', () => {
  it('caps proof images at 10 MB', () => {
    expect(MAX_PROOF_IMAGE_SIZE_BYTES).toBe(10 * 1024 * 1024);
  });

  it('accepts jpeg, png, and webp only', () => {
    expect(ALLOWED_PROOF_IMAGE_MIME_TYPES.test('image/jpeg')).toBe(true);
    expect(ALLOWED_PROOF_IMAGE_MIME_TYPES.test('image/jpg')).toBe(true);
    expect(ALLOWED_PROOF_IMAGE_MIME_TYPES.test('image/png')).toBe(true);
    expect(ALLOWED_PROOF_IMAGE_MIME_TYPES.test('image/webp')).toBe(true);
  });

  it('rejects pdf and svg', () => {
    expect(ALLOWED_PROOF_IMAGE_MIME_TYPES.test('application/pdf')).toBe(false);
    expect(ALLOWED_PROOF_IMAGE_MIME_TYPES.test('image/svg+xml')).toBe(false);
    expect(ALLOWED_PROOF_IMAGE_MIME_TYPES.test('image/gif')).toBe(false);
  });
});
