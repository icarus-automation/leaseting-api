import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  Type,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { AccessContextService, RequestWithSession } from './access-context.service';
import { ALLOWED_AUDIENCES_KEY } from './allow-audience.decorator';
import { DedicatedAppAudience, isDedicatedAppRole } from './organization-roles';
import type { Permission } from './permissions';
import { PERMISSION_MATCH_KEY, REQUIRED_PERMISSIONS_KEY } from './require-permission.decorator';
import type { PermissionMatch } from './require-permission.decorator';
import { SIGNED_IN_KEY } from './signed-in.decorator';

type RouteHandler = ReturnType<ExecutionContext['getHandler']>;

/** How a route declares who may call it. An `undeclared` route is denied to everyone. */
export type RouteAccess =
  | { kind: 'permission'; permissions: readonly Permission[] }
  | { kind: 'public' }
  | { kind: 'platform' }
  | { kind: 'audience' }
  | { kind: 'signed-in' }
  | { kind: 'undeclared' };

/**
 * Reads a route's access declaration. A permission requirement wins over any
 * other marker, so pairing it with one can only narrow access.
 */
export function readRouteAccess(reflector: Reflector, handler: RouteHandler, controller: Type): RouteAccess {
  const permissions = reflector.get<Permission[] | undefined>(REQUIRED_PERMISSIONS_KEY, handler);
  if (permissions?.length) return { kind: 'permission', permissions };

  const targets = [handler, controller];
  if (reflector.getAllAndOverride<boolean>('PUBLIC', targets)) return { kind: 'public' };

  // Platform super admin routes: the Better Auth guard checks user.role.
  if (reflector.getAllAndOverride<string[]>('ROLES', targets)?.length) return { kind: 'platform' };

  if (reflector.getAllAndOverride<boolean>(SIGNED_IN_KEY, targets)) return { kind: 'signed-in' };

  // Dedicated app routes: AudienceGuard lets the named audience in, and the
  // services behind them check the account.
  const audiences = reflector.getAllAndOverride<DedicatedAppAudience[]>(ALLOWED_AUDIENCES_KEY, targets);
  const orgRoles = reflector.getAllAndOverride<string[]>('ORG_ROLES', targets);
  if (audiences?.length || (orgRoles?.length && orgRoles.every(isDedicatedAppRole))) {
    return { kind: 'audience' };
  }

  return { kind: 'undeclared' };
}

// Same body as the Better Auth guard's 403, so clients see no difference.
const insufficientPermissions = () =>
  new ForbiddenException({ code: 'FORBIDDEN', message: 'Insufficient permissions' });

/**
 * Global, deny-by-default staff authorization. Runs after AudienceGuard, which
 * has already turned dedicated app sessions away from staff routes.
 */
@Injectable()
export class PermissionGuard implements CanActivate {
  private readonly logger = new Logger(PermissionGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly accessContext: AccessContextService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const handler = context.getHandler();
    const controller = context.getClass();
    const access = readRouteAccess(this.reflector, handler, controller);

    if (access.kind === 'permission') {
      const request = context.switchToHttp().getRequest<RequestWithSession>();
      const { permissions } = await this.accessContext.resolve(request);
      const match = this.reflector.get<PermissionMatch>(PERMISSION_MATCH_KEY, handler) ?? 'all';
      const holds = (permission: (typeof access.permissions)[number]) => permissions.includes(permission);
      const allowed =
        match === 'any' ? access.permissions.some(holds) : access.permissions.every(holds);
      if (allowed) return true;
      throw insufficientPermissions();
    }

    if (access.kind !== 'undeclared') return true;

    this.logger.error(`${controller.name}.${handler.name} declares no access rule, so it is denied to everyone`);
    throw insufficientPermissions();
  }
}
