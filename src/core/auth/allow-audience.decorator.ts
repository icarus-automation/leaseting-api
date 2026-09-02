import { SetMetadata } from '@nestjs/common';

import type { DedicatedAppAudience } from './organization-roles';

export const ALLOWED_AUDIENCES_KEY = 'ALLOWED_AUDIENCES';

/**
 * Opts a route out of `AudienceGuard`'s default-deny for the listed
 * single-purpose app audiences — Residence Care (`tenant`) and the parking
 * terminal (`parking`). Staff always pass; this only widens the door.
 *
 * `/users/me` opts in to every audience so each client can read its own
 * session and decide whether it belongs there.
 */
export const AllowAudience = (...audiences: DedicatedAppAudience[]) =>
  SetMetadata(ALLOWED_AUDIENCES_KEY, audiences);
