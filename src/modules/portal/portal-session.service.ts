import { ForbiddenException, Inject, Injectable, Scope, UnauthorizedException } from '@nestjs/common';
import { REQUEST } from '@nestjs/core';
import { ResidentAccountStatus } from '@prisma/client';
import type { UserSession } from '@thallesp/nestjs-better-auth';
import type { Request } from 'express';

import { STAFF_MOBILE_REJECTION, RESIDENT_ROLE } from '../../core/auth/organization-roles';
import { PrismaService } from '../../core/database/prisma.service';
import { withTenantContext } from '../../core/database/tenant-context';

type RequestWithSession = Request & { session?: UserSession | null };

export const PASSWORD_CHANGE_REQUIRED = 'Change your temporary password before continuing.';

export interface PortalAccountContext {
  userId: string;
  residentId: string;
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
        role: RESIDENT_ROLE,
        ...(session.session.activeOrganizationId
          ? { organizationId: session.session.activeOrganizationId }
          : {}),
      },
    });
    if (!membership) throw new ForbiddenException(STAFF_MOBILE_REJECTION);

    const client = withTenantContext(this.prisma, membership.organizationId);
    const account = await client.residentAccount.findUnique({
      where: { userId: session.user.id },
      include: { resident: true, user: { select: { email: true } } },
    });
    if (!account || account.resident.isArchived || account.status !== ResidentAccountStatus.ACTIVE) {
      throw new ForbiddenException('Residence Care access is not available');
    }

    if (account.mustChangePassword && !options?.allowPasswordPending) {
      throw new ForbiddenException(PASSWORD_CHANGE_REQUIRED);
    }

    return {
      userId: session.user.id,
      residentId: account.residentId,
      organizationId: account.organizationId,
      mustChangePassword: account.mustChangePassword,
      email: account.user.email,
      firstName: account.resident.firstName,
      lastName: account.resident.lastName,
    };
  }
}
