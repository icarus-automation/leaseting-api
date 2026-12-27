/** Per set: the problem photos, the completion proof, and the photos of a reopening each get this many. */
export const MAX_MAINTENANCE_REQUEST_PHOTOS = 3;

export const TOO_MANY_PHOTOS = `Attach at most ${MAX_MAINTENANCE_REQUEST_PHOTOS} photos.`;

export const MAINTENANCE_REQUEST_PHOTO_PREFIX = 'maintenance-request-photos';

export const MAX_MAINTENANCE_REQUEST_TITLE_LENGTH = 120;
export const MAX_MAINTENANCE_REQUEST_NOTES_LENGTH = 2000;
export const MAX_RESOLVE_NOTE_LENGTH = 500;
export const MAX_CANCEL_REASON_LENGTH = 500;
export const MAX_REOPEN_NOTE_LENGTH = 500;
export const MAX_COMMENT_LENGTH = 2000;

export const MAX_IDEMPOTENCY_KEY_LENGTH = 200;
