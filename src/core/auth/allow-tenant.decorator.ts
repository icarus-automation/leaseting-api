import { SetMetadata } from '@nestjs/common';

export const ALLOW_TENANT_KEY = 'ALLOW_TENANT';

/** Lets a tenant session reach this route (e.g. /users/me for audience detection). */
export const AllowTenantAccess = () => SetMetadata(ALLOW_TENANT_KEY, true);
