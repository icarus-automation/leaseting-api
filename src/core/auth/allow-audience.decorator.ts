import { SetMetadata } from '@nestjs/common';

import type { DedicatedAppAudience } from './organization-roles';

export const ALLOWED_AUDIENCES_KEY = 'ALLOWED_AUDIENCES';

export const AllowAudience = (...audiences: DedicatedAppAudience[]) =>
  SetMetadata(ALLOWED_AUDIENCES_KEY, audiences);
