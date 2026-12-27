import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { AccessContextService, RequestWithSession } from './access-context.service';
import { ALLOWED_AUDIENCES_KEY } from './allow-audience.decorator';
import { AUDIENCE_REJECTION, DedicatedAppAudience, audienceOf } from './organization-roles';

@Injectable()
export class AudienceGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly accessContext: AccessContextService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>('PUBLIC', [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<RequestWithSession>();
    if (!request.session?.user?.id) return true;

    // A deactivated membership still names its audience here, so a resident or attendant
    // who was turned off is refused on staff routes rather than read as staff.
    const membership = await this.accessContext.membershipOf(request);
    const role = membership?.role ?? null;
    const audience = audienceOf(role);
    if (audience === 'staff') return true;

    const requiredOrgRoles = this.reflector.getAllAndOverride<string[]>('ORG_ROLES', [
      context.getHandler(),
      context.getClass(),
    ]);
    if (role && requiredOrgRoles?.includes(role)) return true;

    const allowedAudiences = this.reflector.getAllAndOverride<DedicatedAppAudience[]>(
      ALLOWED_AUDIENCES_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (allowedAudiences?.includes(audience)) return true;

    throw new ForbiddenException(AUDIENCE_REJECTION[audience]);
  }
}
