/** Photos a tenant can attach to one request. The database enforces the same cap. */
export const MAX_MAINTENANCE_REQUEST_PHOTOS = 3;

/**
 * R2 prefix for request photos. It is listed in PRIVATE_MEDIA_PREFIXES, so the
 * anonymous media proxy refuses these keys and only the authenticated photo
 * routes stream them.
 */
export const MAINTENANCE_REQUEST_PHOTO_PREFIX = 'maintenance-request-photos';

export const MAX_MAINTENANCE_REQUEST_TITLE_LENGTH = 120;
export const MAX_MAINTENANCE_REQUEST_NOTES_LENGTH = 2000;
export const MAX_RESOLVE_NOTE_LENGTH = 500;

/** A client retry key is a UUID in practice; anything this long is not one. */
export const MAX_IDEMPOTENCY_KEY_LENGTH = 200;
