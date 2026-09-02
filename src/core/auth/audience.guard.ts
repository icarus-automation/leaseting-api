import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { UserSession } from '@thallesp/nestjs-better-auth';
import type { Request } from 'express';

import { PrismaService } from '../database/prisma.service';
import { ALLOWED_AUDIENCES_KEY } from './allow-audience.decorator';
import { AUDIENCE_REJECTION, DedicatedAppAudience, audienceOf } from './organization-roles';

type RequestWithSession = Request & { session?: UserSession | null };

/**
 * Default-deny for every non-staff organization role.
 *
 * Hiding a button is not security: staff controllers are closed to Residence
 * Care and parking terminal sessions unless the route opts in with
 * `@AllowAudience(...)`, or names the role in `@OrgRoles`. Portal routes opt
 * in; `/users/me` opts in for every audience so a client can detect that the
 * session belongs to a different app and clear it.
 */
@Injectable()
export class AudienceGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>('PUBLIC', [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<RequestWithSession>();
    const session = request.session;
    if (!session?.user?.id) return true;

    const organizationId = session.session.activeOrganizationId;
    const membership = organizationId
      ? await this.prisma.member.findFirst({
          where: { userId: session.user.id, organizationId },
          select: { role: true },
        })
      : await this.prisma.member.findFirst({
          where: { userId: session.user.id },
          select: { role: true },
        });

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
