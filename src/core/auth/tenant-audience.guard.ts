import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { UserSession } from '@thallesp/nestjs-better-auth';
import type { Request } from 'express';

import { PrismaService } from '../database/prisma.service';
import { ALLOW_TENANT_KEY } from './allow-tenant.decorator';

type RequestWithSession = Request & { session?: UserSession | null };

export const TENANT_WEB_REJECTION = 'Use the Residence Care mobile app.';
export const STAFF_MOBILE_REJECTION = 'Staff accounts cannot use Residence Care.';

/**
 * Default-deny for the tenant organization role.
 *
 * Hiding a button is not security: every existing staff controller is closed
 * to tenant sessions unless `@OrgRoles` explicitly includes `tenant`. Portal
 * routes opt in; `/users/me` also opts in so the web client can detect the
 * audience and clear the session.
 */
@Injectable()
export class TenantAudienceGuard implements CanActivate {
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

    if (membership?.role !== 'tenant') return true;

    const requiredOrgRoles = this.reflector.getAllAndOverride<string[]>('ORG_ROLES', [
      context.getHandler(),
      context.getClass(),
    ]);
    if (requiredOrgRoles?.includes('tenant')) return true;

    const allowTenant = this.reflector.getAllAndOverride<boolean>(ALLOW_TENANT_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (allowTenant) return true;

    throw new ForbiddenException(TENANT_WEB_REJECTION);
  }
}
