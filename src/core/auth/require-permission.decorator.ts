import { SetMetadata } from '@nestjs/common';

import type { Permission } from './permissions';

export const REQUIRED_PERMISSIONS_KEY = 'REQUIRED_PERMISSIONS';

/** `all` requires every listed permission. `any` requires one of them. */
export const PERMISSION_MATCH_KEY = 'PERMISSION_MATCH';

export type PermissionMatch = 'all' | 'any';

/**
 * Gates a staff route on catalog permissions. The caller needs every listed
 * permission in their active organization. Methods only, on purpose: each
 * route states its own permission, so a new route never inherits a broader
 * one from its controller.
 */
export const RequirePermission = (permission: Permission, ...more: Permission[]): MethodDecorator =>
  SetMetadata(REQUIRED_PERMISSIONS_KEY, [permission, ...more]);

/** The caller needs one of these permissions. The service still checks which one fits the target. */
export const RequireAnyPermission = (...permissions: [Permission, Permission, ...Permission[]]): MethodDecorator =>
  (target, propertyKey, descriptor) => {
    SetMetadata(REQUIRED_PERMISSIONS_KEY, permissions)(target, propertyKey, descriptor);
    SetMetadata(PERMISSION_MATCH_KEY, 'any' satisfies PermissionMatch)(target, propertyKey, descriptor);
    return descriptor;
  };
