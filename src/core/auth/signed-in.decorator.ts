import { SetMetadata } from '@nestjs/common';

export const SIGNED_IN_KEY = 'SIGNED_IN';

/**
 * Any signed-in caller acting on their own account, with or without an
 * organization or permissions. AudienceGuard still turns away Residence Care
 * and parking terminal accounts unless the route also allows their audience.
 */
export const SignedIn = () => SetMetadata(SIGNED_IN_KEY, true);
