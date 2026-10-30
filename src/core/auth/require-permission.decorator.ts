import { SetMetadata } from '@nestjs/common';

import type { Permission } from './permissions';

export const REQUIRED_PERMISSIONS_KEY = 'REQUIRED_PERMISSIONS';

/**
 * Gates a staff route on catalog permissions. The caller needs every listed
 * permission in their active organization. Methods only, on purpose: each
 * route states its own permission, so a new route never inherits a broader
 * one from its controller.
 */
export const RequirePermission = (permission: Permission, ...more: Permission[]): MethodDecorator =>
  SetMetadata(REQUIRED_PERMISSIONS_KEY, [permission, ...more]);
