import { Injectable } from '@nestjs/common';
import { MemberStatus, Prisma } from '@prisma/client';
import type { UserSession } from '@thallesp/nestjs-better-auth';
import type { Request } from 'express';

import { PrismaService } from '../database/prisma.service';
import { findCustomRoles, roleNameOf, toCustomRoleMap } from './custom-roles';
import { Audience, audienceOf } from './organization-roles';
import { Permission, grantedPermissionsOf, permissionsOf } from './permissions';
import { PropertyScope } from './property-scope';

export type RequestWithSession = Request & { session?: UserSession | null };

export interface AccessContext {
  /** The session's active organization, or null when none is selected. */
  organizationId: string | null;
  /**
   * The member role in the active organization. Without one, the role of any
   * membership, which is what `/users/me` has always reported. A custom role
   * appears as its id.
   */
  role: string | null;
  /** The role's label or custom name, or null without a role. */
  roleName: string | null;
  audience: Audience;
  /**
   * What the role grants, plus the codes given to a parking attendant's account.
   * Empty without an active organization: staff routes act on one.
   */
  permissions: readonly Permission[];
  /**
   * The properties the caller may work with in the active organization.
   * No property at all without an active membership there.
   */
  propertyScope: PropertyScope;
}

const callerMembershipSelect = {
  role: true,
  status: true,
  organizationId: true,
  propertyIds: true,
  grantedPermissions: true,
} satisfies Prisma.MemberSelect;

export type CallerMembership = Prisma.MemberGetPayload<{ select: typeof callerMembershipSelect }>;

/**
 * Resolves who the caller is in their organization once per request, for the
 * audience and permission guards, the property limits services apply, and
 * handlers that report access back to the client.
 */
@Injectable()
export class AccessContextService {
  private readonly resolved = new WeakMap<RequestWithSession, Promise<AccessContext>>();
  private readonly memberships = new WeakMap<RequestWithSession, Promise<CallerMembership | null>>();

  constructor(private readonly prisma: PrismaService) {}

  resolve(request: RequestWithSession): Promise<AccessContext> {
    const cached = this.resolved.get(request);
    if (cached) return cached;

    const access = this.loadAccess(request);
    this.resolved.set(request, access);
    return access;
  }

  /**
   * The caller's membership in the active organization, or any one of theirs without one,
   * read once per request. It can be deactivated: check `status` before granting anything.
   */
  membershipOf(request: RequestWithSession): Promise<CallerMembership | null> {
    const cached = this.memberships.get(request);
    if (cached) return cached;

    const membership = this.loadMembership(request.session);
    this.memberships.set(request, membership);
    return membership;
  }

  private async loadMembership(session: UserSession | null | undefined): Promise<CallerMembership | null> {
    const userId = session?.user?.id;
    if (!userId) return null;

    const organizationId = session?.session?.activeOrganizationId;
    return this.prisma.member.findFirst({
      where: { userId, ...(organizationId && { organizationId }) },
      // An active membership comes before a deactivated one: MemberStatus lists ACTIVE first.
      ...(!organizationId && { orderBy: { status: 'asc' } }),
      select: callerMembershipSelect,
    });
  }

  private async loadAccess(request: RequestWithSession): Promise<AccessContext> {
    const { session } = request;
    const organizationId = session?.session?.activeOrganizationId ?? null;
    const userId = session?.user?.id;
    if (!userId) {
      return {
        organizationId,
        role: null,
        roleName: null,
        audience: audienceOf(null),
        permissions: [],
        propertyScope: PropertyScope.NONE,
      };
    }

    // A deactivated membership counts as none: no role, no permissions, in
    // that organization only.
    const stored = await this.membershipOf(request);
    const membership = stored?.status === MemberStatus.ACTIVE ? stored : null;
    const role = membership?.role ?? null;
    // A custom role is read from the membership's own organization, so a
    // role id can never resolve against another organization's roles.
    const customRoles = membership ? await findCustomRoles(this.prisma, membership.organizationId, [role]) : [];
    const isActiveHere = Boolean(organizationId && membership);

    return {
      organizationId,
      role,
      roleName: roleNameOf(role, customRoles),
      audience: audienceOf(role),
      permissions: isActiveHere
        ? [
            ...permissionsOf(role, toCustomRoleMap(customRoles)),
            ...grantedPermissionsOf(role, membership?.grantedPermissions ?? []),
          ]
        : [],
      propertyScope: isActiveHere ? PropertyScope.forMember(role, membership?.propertyIds ?? []) : PropertyScope.NONE,
    };
  }
}
