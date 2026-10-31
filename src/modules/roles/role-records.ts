import { AuditTargetType, Prisma } from '@prisma/client';

import { CUSTOM_ROLE_SELECT, CustomRoleRecord, permissionsOfCustomRole } from '../../core/auth/custom-roles';
import { Audience, OrganizationMemberRole, audienceOf, isSystemRole } from '../../core/auth/organization-roles';
import { Permission, ROLE_METADATA, permissionsOf, roleNamesOf } from '../../core/auth/permissions';
import { ASSIGNABLE_ROLES, RoleGrant } from '../members/member-policy';
import type { RoleKind } from './dto/filter-roles.dto';
import { roleNotFound } from './role-policy';

export interface RoleResponse {
  /** A system role's name, e.g. `member`, or a custom role's UUID. `Member.role` holds this value. */
  id: string;
  name: string;
  description: string | null;
  kind: RoleKind;
  /** System roles are locked: never edited, toggled or deleted. */
  isLocked: boolean;
  /** Always true for system roles. An inactive custom role can't be newly assigned; holders keep it. */
  isActive: boolean;
  /** The member role change accepts it right now. */
  isAssignable: boolean;
  audience: Audience;
  permissions: Permission[];
  /** Everyone here who holds the role, deactivated people included. */
  memberCount: number;
  createdAt: Date | null;
  updatedAt: Date | null;
}

/** A role a member role change may give, with its display name. */
export interface NamedRoleGrant extends RoleGrant {
  name: string;
}

export function toSystemRoleResponse(id: OrganizationMemberRole, memberCount: number): RoleResponse {
  return {
    id,
    name: ROLE_METADATA[id].label,
    description: ROLE_METADATA[id].description,
    kind: 'system',
    isLocked: true,
    isActive: true,
    isAssignable: (ASSIGNABLE_ROLES as readonly string[]).includes(id),
    audience: audienceOf(id),
    permissions: permissionsOf(id),
    memberCount,
    createdAt: null,
    updatedAt: null,
  };
}

export function toCustomRoleResponse(role: CustomRoleRecord, memberCount: number): RoleResponse {
  return {
    id: role.role,
    name: role.name,
    description: role.description,
    kind: 'custom',
    isLocked: false,
    isActive: role.isActive,
    isAssignable: role.isActive,
    audience: audienceOf(role.role),
    permissions: permissionsOfCustomRole(role),
    memberCount,
    createdAt: role.createdAt,
    updatedAt: role.updatedAt,
  };
}

export const roleTarget = (role: Pick<CustomRoleRecord, 'role' | 'name'>) => ({
  type: AuditTargetType.ROLE,
  id: role.role,
  label: role.name,
});

/** What the audit log keeps of a custom role. */
export const roleSnapshot = (role: CustomRoleRecord) => ({
  name: role.name,
  description: role.description,
  isActive: role.isActive,
  permissions: permissionsOfCustomRole(role),
});

/**
 * Locks a custom role's row until commit and reads it, so an assignment, a
 * toggle and a delete of the same role run one after another: a role being
 * deleted can't be handed out, and a role being handed out can't be deleted.
 */
export async function lockCustomRole(
  tx: Prisma.TransactionClient,
  organizationId: string,
  roleId: string,
): Promise<CustomRoleRecord> {
  const [locked] = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "organization_roles"
    WHERE "organization_id" = ${organizationId} AND "role" = ${roleId}
    FOR UPDATE
  `;
  if (!locked) throw roleNotFound();
  return tx.organizationRole.findUniqueOrThrow({ where: { id: locked.id }, select: CUSTOM_ROLE_SELECT });
}

/**
 * How many members hold each role here, deactivated ones included, keyed by
 * role id. Narrowed to one role when `roleId` is given. A member holding a
 * comma-separated list counts toward each role in it.
 */
export async function countRoleHolders(
  db: Pick<Prisma.TransactionClient, 'member'>,
  organizationId: string,
  roleId?: string,
): Promise<Map<string, number>> {
  const groups = await db.member.groupBy({
    by: ['role'],
    where: { organizationId, ...(roleId !== undefined && { role: { contains: roleId } }) },
    _count: { _all: true },
  });

  const holders = new Map<string, number>();
  for (const group of groups) {
    for (const name of roleNamesOf(group.role)) holders.set(name, (holders.get(name) ?? 0) + group._count._all);
  }
  return holders;
}

/**
 * The role a member role change names. A custom role is locked until commit
 * (see lockCustomRole); a missing one, or one from another organization,
 * answers 404.
 */
export async function findRoleGrant(
  tx: Prisma.TransactionClient,
  organizationId: string,
  roleId: string,
): Promise<NamedRoleGrant> {
  if (isSystemRole(roleId)) {
    return { id: roleId, name: ROLE_METADATA[roleId].label, isActive: true, permissions: permissionsOf(roleId) };
  }

  const role = await lockCustomRole(tx, organizationId, roleId);
  return { id: role.role, name: role.name, isActive: role.isActive, permissions: permissionsOfCustomRole(role) };
}
