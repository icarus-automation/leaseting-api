import { ForbiddenException, Inject, Injectable, Scope, UnauthorizedException } from '@nestjs/common';
import { REQUEST } from '@nestjs/core';
import { TenantAccountStatus } from '@prisma/client';
import type { UserSession } from '@thallesp/nestjs-better-auth';
import type { Request } from 'express';

import { STAFF_MOBILE_REJECTION, TENANT_ROLE } from '../../core/auth/organization-roles';
import { PrismaService } from '../../core/database/prisma.service';
import { withTenantContext } from '../../core/database/tenant-context';

type RequestWithSession = Request & { session?: UserSession | null };

export const PASSWORD_CHANGE_REQUIRED = 'Change your temporary password before continuing.';

export interface PortalAccountContext {
  userId: string;
  tenantId: string;
  organizationId: string;
  mustChangePassword: boolean;
  email: string;
  firstName: string;
  lastName: string;
}

@Injectable({ scope: Scope.REQUEST })
export class PortalSessionService {
  constructor(
    @Inject(REQUEST) private readonly request: RequestWithSession,
    private readonly prisma: PrismaService,
  ) {}

  async requireAccount(options?: { allowPasswordPending?: boolean }): Promise<PortalAccountContext> {
    const session = this.request.session;
    if (!session?.user?.id) throw new UnauthorizedException();

    const membership = await this.prisma.member.findFirst({
      where: {
        userId: session.user.id,
        role: TENANT_ROLE,
        ...(session.session.activeOrganizationId
          ? { organizationId: session.session.activeOrganizationId }
          : {}),
      },
    });
    if (!membership) throw new ForbiddenException(STAFF_MOBILE_REJECTION);

    const client = withTenantContext(this.prisma, membership.organizationId);
    const account = await client.tenantAccount.findUnique({
      where: { userId: session.user.id },
      include: { tenant: true, user: { select: { email: true } } },
    });
    if (!account || account.tenant.isArchived || account.status !== TenantAccountStatus.ACTIVE) {
      throw new ForbiddenException('Residence Care access is not available');
    }

    if (account.mustChangePassword && !options?.allowPasswordPending) {
      throw new ForbiddenException(PASSWORD_CHANGE_REQUIRED);
    }

    return {
      userId: session.user.id,
      tenantId: account.tenantId,
      organizationId: account.organizationId,
      mustChangePassword: account.mustChangePassword,
      email: account.user.email,
      firstName: account.tenant.firstName,
      lastName: account.tenant.lastName,
    };
  }
}
