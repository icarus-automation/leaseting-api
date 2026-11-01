import { Injectable, NotFoundException } from '@nestjs/common';
import { AuditAction, MemberStatus, Prisma, ResidentAccountStatus } from '@prisma/client';
import type { IncomingHttpHeaders } from 'node:http';

import { PaginatedResponse, toPaginated } from '../../common/responses/paginated-api.response';
import { CustomRoleReader, findCustomRoles, permissionsInOrganization, roleNameOf } from '../../core/auth/custom-roles';
import { OrganizationAuthService } from '../../core/auth/organization-auth.service';
import { DEDICATED_APP_ROLES, PARKING_ATTENDANT_ROLE, RESIDENT_ROLE } from '../../core/auth/organization-roles';
import { PropertyScope } from '../../core/auth/property-scope';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { AuditActor, AuditEventsService } from '../audit-events/audit-events.service';
import { findRoleGrant } from '../roles/role-records';
import { ChangeMemberRoleDTO } from './dto/change-member-role.dto';
import { FilterMembersDTO, MemberAudience } from './dto/filter-members.dto';
import { SetPropertyAccessDTO } from './dto/set-property-access.dto';
import {
  MEMBER_SELECT,
  MemberRecord,
  MemberResponse,
  findActorMember,
  findLastSessionActivity,
  findMember,
  lockActiveOwners,
  lockMember,
  memberTarget,
  toMemberResponse,
} from './member-records';
import {
  assertCanChangeMemberPropertyAccess,
  assertCanChangeRole,
  assertCanDeactivate,
  assertCanReactivate,
  assertCanTransferOwnership,
} from './member-policy';
import {
  PropertyAccessResponse,
  assertAssignableProperties,
  effectivePropertyIds,
  findPropertyRefs,
  normalizePropertyIds,
  propertyAccessSnapshot,
  samePropertyIds,
  toPropertyAccess,
} from './property-access';

export interface OwnershipTransferResponse {
  previousOwner: MemberResponse;
  newOwner: MemberResponse;
}

// Custom roles are staff roles, so staff is every role but the app-only ones.
const AUDIENCE_ROLES: Record<MemberAudience, Prisma.StringFilter> = {
  staff: { notIn: DEDICATED_APP_ROLES },
  residents: { equals: RESIDENT_ROLE },
  attendants: { equals: PARKING_ATTENDANT_ROLE },
};

const OWNER_ROLE = 'owner';
// The role a previous owner keeps after handing ownership over.
const PREVIOUS_OWNER_ROLE = 'admin';

/** Mirrors accessStatusOf, as a filter. */
const DEACTIVATED_MEMBER: Prisma.MemberWhereInput = {
  OR: [
    { status: MemberStatus.DEACTIVATED },
    { role: RESIDENT_ROLE, user: { residentAccount: { is: { status: ResidentAccountStatus.DISABLED } } } },
    { role: PARKING_ATTENDANT_ROLE, user: { banned: true } },
  ],
};

/** Anything that reads custom roles and properties: the RLS client or a transaction. */
type MemberReader = CustomRoleReader & Parameters<typeof findPropertyRefs>[0];

@Injectable()
export class MembersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantPrisma: TenantPrismaService,
    private readonly propertyScope: PropertyScopeService,
    private readonly organizationAuth: OrganizationAuthService,
    private readonly auditEvents: AuditEventsService,
  ) {}

  async getAllMembers(query: FilterMembersDTO): Promise<PaginatedResponse<MemberResponse>> {
    const organizationId = this.tenantPrisma.organizationId;
    const filters: Prisma.MemberWhereInput[] = [{ organizationId }];
    if (query.role) filters.push({ role: query.role });
    if (query.audience) filters.push({ role: AUDIENCE_ROLES[query.audience] });
    if (query.status) filters.push(query.status === 'DEACTIVATED' ? DEACTIVATED_MEMBER : { NOT: DEACTIVATED_MEMBER });
    if (query.q) {
      filters.push({
        user: {
          OR: [
            { name: { contains: query.q, mode: 'insensitive' } },
            { email: { contains: query.q, mode: 'insensitive' } },
          ],
        },
      });
    }

    // Through the RLS client: a resident's access status lives in resident_accounts.
    const where: Prisma.MemberWhereInput = { AND: filters };
    const client = this.tenantPrisma.client;
    const [members, total] = await Promise.all([
      client.member.findMany({
        where,
        select: MEMBER_SELECT,
        orderBy: [{ user: { name: 'asc' } }, { id: 'asc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      client.member.count({ where }),
    ]);

    const responses = await this.present(client, organizationId, members, await this.propertyScope.resolve());
    return toPaginated(responses, total, query);
  }

  /** Anyone's limits, read with the members:view permission. Owners and residents always have every property. */
  async getMemberPropertyAccess(memberId: string): Promise<PropertyAccessResponse> {
    const organizationId = this.tenantPrisma.organizationId;
    const member = await this.tenantPrisma.client.member.findFirst({
      where: { id: memberId, organizationId },
      select: { role: true, propertyIds: true },
    });
    if (!member) throw new NotFoundException('Member not found');

    const propertyIds = effectivePropertyIds(member.role, member.propertyIds);
    const refs = await findPropertyRefs(
      this.tenantPrisma.client,
      organizationId,
      propertyIds,
      await this.propertyScope.resolve(),
    );
    return toPropertyAccess(propertyIds, refs);
  }

  /**
   * Replaces a staff member's property limits. `[]` gives every property. A
   * request that changes nothing writes nothing.
   */
  async setMemberPropertyAccess(
    actor: AuditActor,
    memberId: string,
    body: SetPropertyAccessDTO,
  ): Promise<MemberResponse> {
    const organizationId = this.tenantPrisma.organizationId;
    const requested = normalizePropertyIds(body.propertyIds);

    return this.organizationAuth.runInTransaction(organizationId, async (tx) => {
      const actorMember = await findActorMember(tx, organizationId, actor.id);
      const actorScope = PropertyScope.forMember(actorMember.role, actorMember.propertyIds);
      const target = await lockMember(tx, organizationId, memberId);
      const current = effectivePropertyIds(target.role, target.propertyIds);
      assertCanChangeMemberPropertyAccess(actorMember, actorScope, { ...target, propertyIds: current }, requested);
      await assertAssignableProperties(tx, organizationId, requested);
      if (samePropertyIds(current, requested)) return this.presentOne(tx, organizationId, target, actorScope);

      await tx.member.update({ where: { id: target.id }, data: { propertyIds: requested } });
      const refs = await findPropertyRefs(tx, organizationId, [...current, ...requested], PropertyScope.ALL);
      await this.auditEvents.record(tx, {
        organizationId,
        action: AuditAction.MEMBER_PROPERTY_ACCESS_CHANGED,
        actor,
        target: memberTarget(target),
        before: propertyAccessSnapshot(current, refs),
        after: propertyAccessSnapshot(requested, refs),
      });

      return this.presentOne(tx, organizationId, { ...target, propertyIds: requested }, actorScope);
    });
  }

  async changeMemberRole(
    actor: AuditActor,
    memberId: string,
    body: ChangeMemberRoleDTO,
    headers: IncomingHttpHeaders,
  ): Promise<MemberResponse> {
    const organizationId = this.tenantPrisma.organizationId;

    return this.organizationAuth.runInTransaction(organizationId, async (tx) => {
      const activeOwnerCount = await lockActiveOwners(tx, organizationId);
      const actorMember = await findActorMember(tx, organizationId, actor.id);
      const target = await findMember(tx, organizationId, memberId);
      // A custom role stays locked until commit, so it can't be deleted or
      // turned off while it is being handed out.
      const role = await findRoleGrant(tx, organizationId, body.role);
      const actorPermissions = await permissionsInOrganization(tx, organizationId, actorMember.role);
      assertCanChangeRole(actorMember, target, role, activeOwnerCount, actorPermissions);

      await this.organizationAuth.updateMemberRole(headers, { organizationId, memberId, role: role.id });
      await this.auditEvents.record(tx, {
        organizationId,
        action: AuditAction.MEMBER_ROLE_CHANGED,
        actor,
        target: memberTarget(target),
        before: { role: target.role, roleName: await this.roleNameIn(tx, organizationId, target.role) },
        after: { role: role.id, roleName: role.name },
      });

      return this.presentOne(tx, organizationId, { ...target, role: role.id }, this.scopeOf(actorMember));
    });
  }

  /** Turns the member off here only, keeps the row, and signs them out everywhere. */
  async deactivateMember(actor: AuditActor, memberId: string): Promise<MemberResponse> {
    const organizationId = this.tenantPrisma.organizationId;

    return this.organizationAuth.runInTransaction(organizationId, async (tx) => {
      const activeOwnerCount = await lockActiveOwners(tx, organizationId);
      const actorMember = await findActorMember(tx, organizationId, actor.id);
      const target = await findMember(tx, organizationId, memberId);
      assertCanDeactivate(actorMember, target, activeOwnerCount);

      const deactivatedAt = new Date();
      await tx.member.update({
        where: { id: target.id },
        data: { status: MemberStatus.DEACTIVATED, deactivatedAt },
      });
      const revoked = await tx.session.deleteMany({ where: { userId: target.user.id } });

      await this.auditEvents.record(tx, {
        organizationId,
        action: AuditAction.MEMBER_DEACTIVATED,
        actor,
        target: memberTarget(target),
        before: { status: target.status },
        after: { status: MemberStatus.DEACTIVATED, revokedSessions: revoked.count },
      });

      return this.presentOne(
        tx,
        organizationId,
        { ...target, status: MemberStatus.DEACTIVATED, deactivatedAt },
        this.scopeOf(actorMember),
      );
    });
  }

  async reactivateMember(actor: AuditActor, memberId: string): Promise<MemberResponse> {
    const organizationId = this.tenantPrisma.organizationId;

    return this.organizationAuth.runInTransaction(organizationId, async (tx) => {
      const actorMember = await findActorMember(tx, organizationId, actor.id);
      const target = await findMember(tx, organizationId, memberId);
      assertCanReactivate(actorMember, target);

      await tx.member.update({
        where: { id: target.id },
        data: { status: MemberStatus.ACTIVE, deactivatedAt: null },
      });
      await this.auditEvents.record(tx, {
        organizationId,
        action: AuditAction.MEMBER_REACTIVATED,
        actor,
        target: memberTarget(target),
        before: { status: target.status, deactivatedAt: target.deactivatedAt?.toISOString() ?? null },
        after: { status: MemberStatus.ACTIVE },
      });

      return this.presentOne(
        tx,
        organizationId,
        { ...target, status: MemberStatus.ACTIVE, deactivatedAt: null },
        this.scopeOf(actorMember),
      );
    });
  }

  /**
   * The owner hands ownership to an active staff member and becomes an admin.
   * Owners are never limited, so the new owner's property limits are cleared.
   */
  async transferOwnership(
    actor: AuditActor,
    memberId: string,
    headers: IncomingHttpHeaders,
  ): Promise<OwnershipTransferResponse> {
    const organizationId = this.tenantPrisma.organizationId;

    return this.organizationAuth.runInTransaction(organizationId, async (tx) => {
      await lockActiveOwners(tx, organizationId);
      const actorMember = await findActorMember(tx, organizationId, actor.id);
      const target = await findMember(tx, organizationId, memberId);
      assertCanTransferOwnership(actorMember, target);

      await this.organizationAuth.updateMemberRole(headers, { organizationId, memberId, role: OWNER_ROLE });
      // Not through Better Auth: its check on an owner demoting themselves
      // counts owners outside this transaction, where the promotion above is
      // not visible yet, and would refuse. The policy cleared the transfer.
      await tx.member.update({ where: { id: actorMember.id }, data: { role: PREVIOUS_OWNER_ROLE } });
      if (target.propertyIds.length > 0) {
        await tx.member.update({ where: { id: target.id }, data: { propertyIds: [] } });
      }

      await this.auditEvents.record(tx, {
        organizationId,
        action: AuditAction.OWNERSHIP_TRANSFERRED,
        actor,
        target: memberTarget(target),
        before: {
          ownerMemberId: actorMember.id,
          newOwnerRole: target.role,
          newOwnerPropertyIds: effectivePropertyIds(target.role, target.propertyIds),
        },
        after: { ownerMemberId: target.id, previousOwnerRole: PREVIOUS_OWNER_ROLE, newOwnerPropertyIds: [] },
      });

      const [previousOwner, newOwner] = await this.present(
        tx,
        organizationId,
        [
          { ...actorMember, role: PREVIOUS_OWNER_ROLE },
          { ...target, role: OWNER_ROLE, propertyIds: [] },
        ],
        PropertyScope.ALL,
      );
      return { previousOwner, newOwner };
    });
  }

  /** Member responses for one page: role names, property names the viewer may see, and session activity. */
  private async present(
    db: MemberReader,
    organizationId: string,
    members: MemberRecord[],
    viewer: PropertyScope,
  ): Promise<MemberResponse[]> {
    const customRoles = await findCustomRoles(
      db,
      organizationId,
      members.map((member) => member.role),
    );
    const propertyRefs = await findPropertyRefs(
      db,
      organizationId,
      members.flatMap((member) => effectivePropertyIds(member.role, member.propertyIds)),
      viewer,
    );
    // Sessions are Better Auth's, outside RLS.
    const sessionActivity = await findLastSessionActivity(
      this.prisma,
      organizationId,
      members.map((member) => member.user.id),
    );

    return members.map((member) =>
      toMemberResponse(member, {
        roleName: roleNameOf(member.role, customRoles),
        propertyRefs,
        lastSessionAt: sessionActivity.get(member.user.id) ?? null,
      }),
    );
  }

  private async presentOne(
    db: MemberReader,
    organizationId: string,
    member: MemberRecord,
    viewer: PropertyScope,
  ): Promise<MemberResponse> {
    const [response] = await this.present(db, organizationId, [member], viewer);
    return response;
  }

  private scopeOf(member: MemberRecord): PropertyScope {
    return PropertyScope.forMember(member.role, member.propertyIds);
  }

  /** The display name of a member's role, read inside the change's transaction. */
  private async roleNameIn(tx: Prisma.TransactionClient, organizationId: string, role: string): Promise<string | null> {
    return roleNameOf(role, await findCustomRoles(tx, organizationId, [role]));
  }
}
