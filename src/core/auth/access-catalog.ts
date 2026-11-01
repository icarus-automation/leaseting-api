import { Audience, ORGANIZATION_MEMBER_ROLES, OrganizationMemberRole, audienceOf } from './organization-roles';
import {
  ALL_PERMISSIONS,
  PERMISSION_GROUPS,
  PERMISSION_METADATA,
  Permission,
  PermissionGroupId,
  ROLE_METADATA,
  permissionsOf,
} from './permissions';

export interface CatalogPermission {
  /** The `area:action` code the UI shows under the label. */
  code: Permission;
  label: string;
  description: string;
  scopable: boolean;
  /** A custom role may hold it. Codes marked `false` stay with owners and admins. */
  grantable: boolean;
}

export interface CatalogGroup {
  id: PermissionGroupId;
  label: string;
  permissions: CatalogPermission[];
}

export interface CatalogRole {
  id: OrganizationMemberRole;
  label: string;
  description: string;
  /** `staff` roles use the web app. `resident` and `parking` roles are locked to their own app. */
  audience: Audience;
  permissions: Permission[];
}

export interface AccessCatalog {
  groups: CatalogGroup[];
  roles: CatalogRole[];
}

function toCatalogPermission(code: Permission): CatalogPermission {
  const { label, description, scopable, grantable } = PERMISSION_METADATA[code];
  return { code, label, description, scopable, grantable };
}

export function buildAccessCatalog(): AccessCatalog {
  return {
    groups: PERMISSION_GROUPS.map((group) => ({
      id: group.id,
      label: group.label,
      permissions: ALL_PERMISSIONS.filter((code) => PERMISSION_METADATA[code].group === group.id).map(
        toCatalogPermission,
      ),
    })),
    roles: ORGANIZATION_MEMBER_ROLES.map((id) => ({
      id,
      ...ROLE_METADATA[id],
      audience: audienceOf(id),
      permissions: permissionsOf(id),
    })),
  };
}

/** Built once: the catalog only changes with a deploy. */
export const ACCESS_CATALOG: AccessCatalog = buildAccessCatalog();
