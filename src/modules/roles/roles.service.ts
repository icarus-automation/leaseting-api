import { Injectable } from '@nestjs/common';
import { AuditAction, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';

import {
  CUSTOM_ROLE_SELECT,
  CustomRoleRecord,
  permissionsInOrganization,
  permissionsOfCustomRole,
} from '../../core/auth/custom-roles';
import { ORGANIZATION_MEMBER_ROLES, isSystemRole } from '../../core/auth/organization-roles';
import { Permission, ROLE_METADATA, permissionsOf, toStatement } from '../../core/auth/permissions';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { AuditActor, AuditEventsService } from '../audit-events/audit-events.service';
import { findActorMember } from '../members/member-records';
import { CreateRoleDTO } from './dto/create-role.dto';
import { DuplicateRoleDTO } from './dto/duplicate-role.dto';
import { FilterRolesDTO } from './dto/filter-roles.dto';
import { SetRoleActiveDTO } from './dto/set-role-active.dto';
import { UpdateRoleDTO } from './dto/update-role.dto';
import {
  ROLE_POLICY_MESSAGES,
  assertActiveChange,
  assertActorHolds,
  assertCopyableRole,
  assertCustomRoleId,
  assertNameIsNotSystemRole,
  assertRoleNotInUse,
  copyNameFor,
  grantablePart,
  nothingToUpdate,
  roleNameKey,
  roleNameTaken,
  roleNotFound,
  toGrantablePermissions,
} from './role-policy';
import {
  RoleResponse,
  countRoleHolders,
  lockCustomRole,
  roleSnapshot,
  roleTarget,
  toCustomRoleResponse,
  toSystemRoleResponse,
} from './role-records';

interface NewRole {
  name: string;
  description: string | null;
  permissions: readonly Permission[];
}

/** The role a copy starts from. */
interface RoleSource {
  id: string;
  name: string;
  description: string | null;
  permissions: Permission[];
}

type AuditJson = Record<string, Prisma.InputJsonValue | null>;

const isUniqueViolation = (error: unknown): boolean =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

const sameCodes = (left: readonly Permission[], right: readonly Permission[]): boolean =>
  left.length === right.length && left.every((code, index) => code === right[index]);

/**
 * Custom roles of the active organization, stored as Better Auth dynamic
 * access control rows so its own checks see them too. Every change is checked
 * by role-policy, written together with its audit event in one transaction,
 * and locks the role row first (see lockCustomRole).
 */
@Injectable()
export class RolesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantPrisma: TenantPrismaService,
    private readonly auditEvents: AuditEventsService,
  ) {}

  /** System roles in catalog order, then custom roles by name. */
  async getAllRoles(query: FilterRolesDTO): Promise<RoleResponse[]> {
    const organizationId = this.tenantPrisma.organizationId;
    // System roles are always active.
    const includeSystem = query.kind !== 'custom' && query.isActive !== false;

    const [customRoles, holders] = await Promise.all([
      this.listCustomRoles(organizationId, query),
      countRoleHolders(this.prisma, organizationId),
    ]);

    return [
      ...(includeSystem ? ORGANIZATION_MEMBER_ROLES.map((id) => toSystemRoleResponse(id, holders.get(id) ?? 0)) : []),
      ...customRoles.map((role) => toCustomRoleResponse(role, holders.get(role.role) ?? 0)),
    ];
  }

  async getRole(roleId: string): Promise<RoleResponse> {
    const organizationId = this.tenantPrisma.organizationId;
    const memberCount = (await countRoleHolders(this.prisma, organizationId, roleId)).get(roleId) ?? 0;
    if (isSystemRole(roleId)) return toSystemRoleResponse(roleId, memberCount);

    const role = await this.prisma.organizationRole.findUnique({
      where: { organizationId_role: { organizationId, role: roleId } },
      select: CUSTOM_ROLE_SELECT,
    });
    if (!role) throw roleNotFound();
    return toCustomRoleResponse(role, memberCount);
  }

  async createRole(actor: AuditActor, body: CreateRoleDTO): Promise<RoleResponse> {
    const organizationId = this.tenantPrisma.organizationId;
    const permissions = toGrantablePermissions(body.permissions);

    return runInTenantTransaction(this.prisma, organizationId, async (tx) => {
      assertActorHolds(await this.actorPermissions(tx, organizationId, actor), permissions);

      const role = await this.insertRole(tx, organizationId, {
        name: body.name,
        description: body.description || null,
        permissions,
      });
      await this.auditEvents.record(tx, {
        organizationId,
        action: AuditAction.ROLE_CREATED,
        actor,
        target: roleTarget(role),
        after: roleSnapshot(role),
      });

      return toCustomRoleResponse(role, 0);
    });
  }

  /** Writes only what changed; a request that changes nothing writes nothing. */
  async updateRole(actor: AuditActor, roleId: string, body: UpdateRoleDTO): Promise<RoleResponse> {
    assertCustomRoleId(roleId);
    if (body.name === undefined && body.description === undefined && body.permissions === undefined) {
      throw nothingToUpdate();
    }
    const organizationId = this.tenantPrisma.organizationId;
    const nextPermissions = body.permissions && toGrantablePermissions(body.permissions);

    return runInTenantTransaction(this.prisma, organizationId, async (tx) => {
      const role = await lockCustomRole(tx, organizationId, roleId);
      const permissions = permissionsOfCustomRole(role);
      const actorPermissions = await this.actorPermissions(tx, organizationId, actor);
      assertActorHolds(actorPermissions, permissions, ROLE_POLICY_MESSAGES.roleAboveYourOwn);
      if (nextPermissions) assertActorHolds(actorPermissions, nextPermissions);

      const before: AuditJson = {};
      const after: AuditJson = {};
      const data: Prisma.OrganizationRoleUpdateInput = {};

      if (body.name !== undefined && body.name !== role.name) {
        const nameKey = roleNameKey(body.name);
        await this.assertNameAvailable(tx, organizationId, nameKey, roleId);
        Object.assign(data, { name: body.name, nameKey });
        before.name = role.name;
        after.name = body.name;
      }

      const description = body.description === undefined ? undefined : body.description || null;
      if (description !== undefined && description !== role.description) {
        data.description = description;
        before.description = role.description;
        after.description = description;
      }

      if (nextPermissions && !sameCodes(nextPermissions, permissions)) {
        data.permission = JSON.stringify(toStatement(nextPermissions));
        before.permissions = permissions;
        after.permissions = nextPermissions;
      }

      const memberCount = (await countRoleHolders(tx, organizationId, roleId)).get(roleId) ?? 0;
      if (!Object.keys(data).length) return toCustomRoleResponse(role, memberCount);

      const updated = await this.writeRole(() =>
        tx.organizationRole.update({
          where: { organizationId_role: { organizationId, role: roleId } },
          data,
          select: CUSTOM_ROLE_SELECT,
        }),
      );
      await this.auditEvents.record(tx, {
        organizationId,
        action: AuditAction.ROLE_UPDATED,
        actor,
        target: roleTarget(updated),
        before,
        after,
      });

      return toCustomRoleResponse(updated, memberCount);
    });
  }

  /**
   * A new, active custom role with the source's permissions. A copy of a
   * system role keeps only the codes a custom role may hold, and starts
   * without a description.
   */
  async duplicateRole(actor: AuditActor, roleId: string, body: DuplicateRoleDTO): Promise<RoleResponse> {
    assertCopyableRole(roleId);
    const organizationId = this.tenantPrisma.organizationId;

    return runInTenantTransaction(this.prisma, organizationId, async (tx) => {
      const source = await this.findRoleSource(tx, organizationId, roleId);
      const permissions = grantablePart(source.permissions);
      assertActorHolds(await this.actorPermissions(tx, organizationId, actor), permissions);

      const name = body.name ?? copyNameFor(source.name, await this.takenNameKeys(tx, organizationId));
      const role = await this.insertRole(tx, organizationId, {
        name,
        description: body.description === undefined ? source.description : body.description || null,
        permissions,
      });
      await this.auditEvents.record(tx, {
        organizationId,
        action: AuditAction.ROLE_DUPLICATED,
        actor,
        target: roleTarget(role),
        after: { ...roleSnapshot(role), sourceRoleId: source.id, sourceRoleName: source.name },
      });

      return toCustomRoleResponse(role, 0);
    });
  }

  /** Turning a role off stops new assignments only: members who hold it keep its permissions. */
  async setRoleActive(actor: AuditActor, roleId: string, body: SetRoleActiveDTO): Promise<RoleResponse> {
    assertCustomRoleId(roleId);
    const organizationId = this.tenantPrisma.organizationId;

    return runInTenantTransaction(this.prisma, organizationId, async (tx) => {
      const role = await lockCustomRole(tx, organizationId, roleId);
      assertActorHolds(
        await this.actorPermissions(tx, organizationId, actor),
        permissionsOfCustomRole(role),
        ROLE_POLICY_MESSAGES.roleAboveYourOwn,
      );
      assertActiveChange(role.isActive, body.isActive);

      const updated = await tx.organizationRole.update({
        where: { organizationId_role: { organizationId, role: roleId } },
        data: { isActive: body.isActive },
        select: CUSTOM_ROLE_SELECT,
      });
      await this.auditEvents.record(tx, {
        organizationId,
        action: body.isActive ? AuditAction.ROLE_ACTIVATED : AuditAction.ROLE_DEACTIVATED,
        actor,
        target: roleTarget(updated),
        before: { isActive: role.isActive },
        after: { isActive: body.isActive },
      });

      const memberCount = (await countRoleHolders(tx, organizationId, roleId)).get(roleId) ?? 0;
      return toCustomRoleResponse(updated, memberCount);
    });
  }

  /** Refused while anyone, deactivated people included, holds the role. Returns the role as it was. */
  async deleteRole(actor: AuditActor, roleId: string): Promise<RoleResponse> {
    assertCustomRoleId(roleId);
    const organizationId = this.tenantPrisma.organizationId;

    return runInTenantTransaction(this.prisma, organizationId, async (tx) => {
      const role = await lockCustomRole(tx, organizationId, roleId);
      assertActorHolds(
        await this.actorPermissions(tx, organizationId, actor),
        permissionsOfCustomRole(role),
        ROLE_POLICY_MESSAGES.roleAboveYourOwn,
      );
      assertRoleNotInUse((await countRoleHolders(tx, organizationId, roleId)).get(roleId) ?? 0);

      await tx.organizationRole.delete({ where: { organizationId_role: { organizationId, role: roleId } } });
      await this.auditEvents.record(tx, {
        organizationId,
        action: AuditAction.ROLE_DELETED,
        actor,
        target: roleTarget(role),
        before: roleSnapshot(role),
      });

      return toCustomRoleResponse(role, 0);
    });
  }

  private async listCustomRoles(organizationId: string, query: FilterRolesDTO): Promise<CustomRoleRecord[]> {
    if (query.kind === 'system') return [];

    // organization_roles carries no RLS (Better Auth reads it outside any
    // organization context), so every query names the organization.
    return this.prisma.organizationRole.findMany({
      where: { organizationId, ...(query.isActive !== undefined && { isActive: query.isActive }) },
      select: CUSTOM_ROLE_SELECT,
      orderBy: [{ nameKey: 'asc' }, { createdAt: 'asc' }],
    });
  }

  /** The actor's own permissions here, read inside the change's transaction. */
  private async actorPermissions(
    tx: Prisma.TransactionClient,
    organizationId: string,
    actor: AuditActor,
  ): Promise<Permission[]> {
    const member = await findActorMember(tx, organizationId, actor.id);
    return permissionsInOrganization(tx, organizationId, member.role);
  }

  private async findRoleSource(
    tx: Prisma.TransactionClient,
    organizationId: string,
    roleId: string,
  ): Promise<RoleSource> {
    if (isSystemRole(roleId)) {
      return { id: roleId, name: ROLE_METADATA[roleId].label, description: null, permissions: permissionsOf(roleId) };
    }

    const role = await tx.organizationRole.findUnique({
      where: { organizationId_role: { organizationId, role: roleId } },
      select: CUSTOM_ROLE_SELECT,
    });
    if (!role) throw roleNotFound();
    return { id: role.role, name: role.name, description: role.description, permissions: permissionsOfCustomRole(role) };
  }

  private async insertRole(
    tx: Prisma.TransactionClient,
    organizationId: string,
    input: NewRole,
  ): Promise<CustomRoleRecord> {
    const nameKey = roleNameKey(input.name);
    await this.assertNameAvailable(tx, organizationId, nameKey);

    return this.writeRole(() =>
      tx.organizationRole.create({
        data: {
          organizationId,
          // Members hold this value in `members.role`, and the API uses it as
          // the role's id. It never changes, so a rename touches no member.
          role: randomUUID(),
          name: input.name,
          nameKey,
          description: input.description,
          permission: JSON.stringify(toStatement(input.permissions)),
        },
        select: CUSTOM_ROLE_SELECT,
      }),
    );
  }

  /** Refuses a system role's name, or another custom role's. */
  private async assertNameAvailable(
    tx: Prisma.TransactionClient,
    organizationId: string,
    nameKey: string,
    exceptRoleId?: string,
  ): Promise<void> {
    assertNameIsNotSystemRole(nameKey);
    const taken = await tx.organizationRole.findFirst({
      where: { organizationId, nameKey, ...(exceptRoleId !== undefined && { role: { not: exceptRoleId } }) },
      select: { role: true },
    });
    if (taken) throw roleNameTaken();
  }

  /** The unique name index settles a race the check above lost. */
  private async writeRole(write: () => Promise<CustomRoleRecord>): Promise<CustomRoleRecord> {
    try {
      return await write();
    } catch (error) {
      throw isUniqueViolation(error) ? roleNameTaken() : error;
    }
  }

  private async takenNameKeys(tx: Prisma.TransactionClient, organizationId: string): Promise<Set<string>> {
    const roles = await tx.organizationRole.findMany({ where: { organizationId }, select: { nameKey: true } });
    return new Set(roles.map((role) => role.nameKey));
  }
}
