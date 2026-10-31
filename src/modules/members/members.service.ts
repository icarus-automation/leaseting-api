import { Injectable } from '@nestjs/common';
import { AuditAction, AuditTargetType, MemberStatus, Prisma, TenantAccountStatus } from '@prisma/client';
import type { IncomingHttpHeaders } from 'node:http';

import { PaginatedResponse, toPaginated } from '../../common/responses/paginated-api.response';
import { findCustomRoles, permissionsInOrganization, roleNameOf } from '../../core/auth/custom-roles';
import { OrganizationAuthService } from '../../core/auth/organization-auth.service';
import { DEDICATED_APP_ROLES, PARKING_ATTENDANT_ROLE, TENANT_ROLE } from '../../core/auth/organization-roles';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { AuditActor, AuditEventsService } from '../audit-events/audit-events.service';
import { findRoleGrant } from '../roles/role-records';
import { FilterMembersDTO, MemberAudience } from './dto/filter-members.dto';
import { ChangeMemberRoleDTO } from './dto/change-member-role.dto';
import {
  MEMBER_SELECT,
  MemberRecord,
  MemberResponse,
  findActorMember,
  findMember,
  lockActiveOwners,
  toMemberResponse,
} from './member-records';
import {
  assertCanChangeRole,
  assertCanDeactivate,
  assertCanReactivate,
  assertCanTransferOwnership,
} from './member-policy';

export interface OwnershipTransferResponse {
  previousOwner: MemberResponse;
  newOwner: MemberResponse;
}

// Custom roles are staff roles, so staff is every role but the app-only ones.
const AUDIENCE_ROLES: Record<MemberAudience, Prisma.StringFilter> = {
  staff: { notIn: DEDICATED_APP_ROLES },
  tenants: { equals: TENANT_ROLE },
  attendants: { equals: PARKING_ATTENDANT_ROLE },
};

const OWNER_ROLE = 'owner';
// The role a previous owner keeps after handing ownership over.
const PREVIOUS_OWNER_ROLE = 'admin';

/** Mirrors accessStatusOf, as a filter. */
const DEACTIVATED_MEMBER: Prisma.MemberWhereInput = {
  OR: [
    { status: MemberStatus.DEACTIVATED },
    { role: TENANT_ROLE, user: { tenantAccount: { is: { status: TenantAccountStatus.DISABLED } } } },
    { role: PARKING_ATTENDANT_ROLE, user: { banned: true } },
  ],
};

const memberTarget = (member: MemberRecord) => ({
  type: AuditTargetType.MEMBER,
  id: member.id,
  label: `${member.user.name} <${member.user.email}>`,
});

@Injectable()
export class MembersService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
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

    // Through the RLS client: a tenant's access status lives in tenant_accounts.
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

    const customRoles = await findCustomRoles(
      client,
      organizationId,
      members.map((member) => member.role),
    );
    return toPaginated(
      members.map((member) => toMemberResponse(member, roleNameOf(member.role, customRoles))),
      total,
      query,
    );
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

      return toMemberResponse({ ...target, role: role.id }, role.name);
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

      return toMemberResponse(
        { ...target, status: MemberStatus.DEACTIVATED, deactivatedAt },
        await this.roleNameIn(tx, organizationId, target.role),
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

      return toMemberResponse(
        { ...target, status: MemberStatus.ACTIVE, deactivatedAt: null },
        await this.roleNameIn(tx, organizationId, target.role),
      );
    });
  }

  /** The owner hands ownership to an active staff member and becomes an admin. */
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

      await this.auditEvents.record(tx, {
        organizationId,
        action: AuditAction.OWNERSHIP_TRANSFERRED,
        actor,
        target: memberTarget(target),
        before: { ownerMemberId: actorMember.id, newOwnerRole: target.role },
        after: { ownerMemberId: target.id, previousOwnerRole: PREVIOUS_OWNER_ROLE },
      });

      return {
        previousOwner: toMemberResponse({ ...actorMember, role: PREVIOUS_OWNER_ROLE }, roleNameOf(PREVIOUS_OWNER_ROLE, [])),
        newOwner: toMemberResponse({ ...target, role: OWNER_ROLE }, roleNameOf(OWNER_ROLE, [])),
      };
    });
  }

  /** The display name of a member's role, read inside the change's transaction. */
  private async roleNameIn(tx: Prisma.TransactionClient, organizationId: string, role: string): Promise<string | null> {
    return roleNameOf(role, await findCustomRoles(tx, organizationId, [role]));
  }
}
