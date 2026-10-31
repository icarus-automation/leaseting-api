import { Prisma } from '@prisma/client';
import type { Role } from 'better-auth/plugins/access';

import { isSystemRole } from './organization-roles';
import { Permission, ROLE_METADATA, customRoleOf, permissionsGrantedBy, permissionsOf, roleNamesOf } from './permissions';

export const CUSTOM_ROLE_SELECT = {
  role: true,
  name: true,
  description: true,
  isActive: true,
  permission: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.OrganizationRoleSelect;

export type CustomRoleRecord = Prisma.OrganizationRoleGetPayload<{ select: typeof CUSTOM_ROLE_SELECT }>;

/** The Prisma client, the RLS client, or a transaction: anything that can read custom roles. */
export interface CustomRoleReader {
  organizationRole: {
    findMany(args: {
      where: Prisma.OrganizationRoleWhereInput;
      select: typeof CUSTOM_ROLE_SELECT;
    }): PromiseLike<CustomRoleRecord[]>;
  };
}

/** The custom role ids in a member's role value: every name that is not a system role. */
export function customRoleIdsOf(role: string | null | undefined): string[] {
  return roleNamesOf(role).filter((name) => !isSystemRole(name));
}

/** Loads the custom roles that `roles` name, from one organization only. Skips the query for system roles. */
export async function findCustomRoles(
  db: CustomRoleReader,
  organizationId: string,
  roles: readonly (string | null | undefined)[],
): Promise<CustomRoleRecord[]> {
  const ids = [...new Set(roles.flatMap(customRoleIdsOf))];
  if (!ids.length) return [];
  return db.organizationRole.findMany({ where: { organizationId, role: { in: ids } }, select: CUSTOM_ROLE_SELECT });
}

export function toCustomRoleMap(records: readonly CustomRoleRecord[]): Map<string, Role> {
  return new Map(records.map((record) => [record.role, customRoleOf(record.permission)]));
}

/** The catalog permissions one custom role grants, in catalog order. */
export function permissionsOfCustomRole(record: Pick<CustomRoleRecord, 'permission'>): Permission[] {
  return permissionsGrantedBy([customRoleOf(record.permission)]);
}

/**
 * A role value's display name: the label of a system role, the name of a
 * custom role. Null when it names no role that exists.
 */
export function roleNameOf(role: string | null | undefined, customRoles: readonly CustomRoleRecord[]): string | null {
  const names = roleNamesOf(role).flatMap((name) => {
    if (isSystemRole(name)) return ROLE_METADATA[name].label;
    return customRoles.find((record) => record.role === name)?.name ?? [];
  });
  return names.length ? names.join(', ') : null;
}

/** What a member's role grants in one organization, custom roles included. */
export async function permissionsInOrganization(
  db: CustomRoleReader,
  organizationId: string,
  role: string | null | undefined,
): Promise<Permission[]> {
  return permissionsOf(role, toCustomRoleMap(await findCustomRoles(db, organizationId, [role])));
}
