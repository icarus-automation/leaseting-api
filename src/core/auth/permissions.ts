import { createAccessControl } from 'better-auth/plugins/access';
import type { Role } from 'better-auth/plugins/access';
import { adminAc, defaultStatements, memberAc, ownerAc } from 'better-auth/plugins/organization/access';

import { OrganizationMemberRole, PARKING_ATTENDANT_ROLE, TENANT_ROLE } from './organization-roles';

/**
 * Every staff permission, as `area: actions`. A permission code is
 * `area:action`, e.g. `payments:void`. This file is the single source of
 * truth: add the action here, describe it in PERMISSION_METADATA (the
 * compiler insists), and decide which system roles hold it.
 */
export const PERMISSION_STATEMENT = {
  properties: ['view', 'manage'],
  units: ['view', 'manage'],
  tenants: ['view', 'manage', 'manage_access'],
  leases: ['view', 'manage'],
  bills: ['view', 'manage'],
  soa: ['view', 'manage'],
  payments: ['view', 'record', 'void'],
  payment_submissions: ['view', 'review'],
  payment_destinations: ['manage'],
  maintenance_requests: ['view', 'manage'],
  parking: ['view', 'void', 'confirm_shift'],
  parking_setup: ['manage'],
  parking_attendants: ['manage'],
  reports: ['view'],
  kit: ['use'],
  organization: ['view', 'update'],
  settings: ['manage'],
  members: ['view', 'invite', 'update', 'deactivate'],
  roles: ['view', 'manage'],
} as const;

type PermissionStatement = typeof PERMISSION_STATEMENT;

export type PermissionArea = keyof PermissionStatement;

export type Permission = {
  [Area in PermissionArea]: `${Area}:${PermissionStatement[Area][number]}`;
}[PermissionArea];

export const ALL_PERMISSIONS: readonly Permission[] = Object.entries(PERMISSION_STATEMENT).flatMap(
  ([area, actions]) => actions.map((action) => `${area}:${action}` as Permission),
);

/** UI sections, in display order. */
export const PERMISSION_GROUPS = [
  { id: 'properties', label: 'Properties' },
  { id: 'tenants', label: 'Tenants and leases' },
  { id: 'billing', label: 'Billing' },
  { id: 'payments', label: 'Payments' },
  { id: 'maintenance', label: 'Maintenance' },
  { id: 'parking', label: 'Parking' },
  { id: 'insights', label: 'Reports and Kit' },
  { id: 'organization', label: 'Organization' },
  { id: 'team', label: 'Team and roles' },
] as const;

export type PermissionGroupId = (typeof PERMISSION_GROUPS)[number]['id'];

export interface PermissionMetadata {
  group: PermissionGroupId;
  /** Plain-language name the UI shows above the code. */
  label: string;
  description: string;
  /** Property-bound: will narrow to a person's assigned properties once property limits ship. */
  scopable: boolean;
}

export const PERMISSION_METADATA: Record<Permission, PermissionMetadata> = {
  'properties:view': {
    group: 'properties',
    label: 'View properties',
    description: 'See properties, floors, floor plans, and property types.',
    scopable: true,
  },
  'properties:manage': {
    group: 'properties',
    label: 'Manage properties',
    description: 'Add, edit, and archive properties and their floors.',
    scopable: true,
  },
  'units:view': {
    group: 'properties',
    label: 'View units',
    description: 'See units, their status, and their rent rates.',
    scopable: true,
  },
  'units:manage': {
    group: 'properties',
    label: 'Manage units',
    description: 'Add, edit, and archive units.',
    scopable: true,
  },
  'tenants:view': {
    group: 'tenants',
    label: 'View tenants',
    description: 'See tenant profiles, payment risk, and Residence Care access.',
    scopable: true,
  },
  'tenants:manage': {
    group: 'tenants',
    label: 'Manage tenants',
    description: 'Add, edit, and archive tenants, and upload or delete their documents.',
    scopable: true,
  },
  'tenants:manage_access': {
    group: 'tenants',
    label: 'Manage Residence Care access',
    description: "Turn on, reset, disable, or restore a tenant's Residence Care login.",
    scopable: true,
  },
  'leases:view': {
    group: 'tenants',
    label: 'View leases',
    description: 'See leases and move-in onboardings.',
    scopable: true,
  },
  'leases:manage': {
    group: 'tenants',
    label: 'Manage leases',
    description:
      'Create, edit, and terminate leases, and run move-in onboardings. Finishing an onboarding posts the opening bills and move-in payments.',
    scopable: true,
  },
  'bills:view': {
    group: 'billing',
    label: 'View bills',
    description: 'See bills, billing totals, charge items, and the late fee rule.',
    scopable: true,
  },
  'bills:manage': {
    group: 'billing',
    label: 'Manage bills',
    description:
      'Create, edit, and delete bills, scan bill photos, text payment reminders, and run rent, late fee, and utility billing.',
    scopable: true,
  },
  'soa:view': {
    group: 'billing',
    label: 'View statements of account',
    description: 'See and download statements of account.',
    scopable: true,
  },
  'soa:manage': {
    group: 'billing',
    label: 'Send statements of account',
    description: 'Generate statements of account and text them to tenants.',
    scopable: true,
  },
  'payments:view': {
    group: 'payments',
    label: 'View payments',
    description: 'See payments, proof of payment, and the accounts tenants pay into.',
    scopable: true,
  },
  'payments:record': {
    group: 'payments',
    label: 'Record payments',
    description: 'Record money received against a bill.',
    scopable: true,
  },
  'payments:void': {
    group: 'payments',
    label: 'Void payments',
    description: 'Reverse a confirmed payment. The payment and the reason stay in its history.',
    scopable: true,
  },
  'payment_submissions:view': {
    group: 'payments',
    label: 'View payment submissions',
    description: 'See payments tenants report through Residence Care, with their proof.',
    scopable: true,
  },
  'payment_submissions:review': {
    group: 'payments',
    label: 'Review payment submissions',
    description: 'Approve or reject payments tenants report through Residence Care.',
    scopable: true,
  },
  'payment_destinations:manage': {
    group: 'payments',
    label: 'Manage payment destinations',
    description: 'Add, edit, and reorder the accounts and wallets tenants pay into.',
    scopable: true,
  },
  'maintenance_requests:view': {
    group: 'maintenance',
    label: 'View maintenance requests',
    description: 'See maintenance requests from tenants, with their photos.',
    scopable: true,
  },
  'maintenance_requests:manage': {
    group: 'maintenance',
    label: 'Handle maintenance requests',
    description: 'Start and resolve maintenance requests.',
    scopable: true,
  },
  'parking:view': {
    group: 'parking',
    label: 'View parking',
    description: 'See parking sessions, shifts, terminals, rate plans, vehicle types, and parking rules.',
    scopable: true,
  },
  'parking:void': {
    group: 'parking',
    label: 'Void parking sessions',
    description: 'Cancel a parking session. The reason stays on record.',
    scopable: true,
  },
  'parking:confirm_shift': {
    group: 'parking',
    label: 'Confirm parking shifts',
    description: 'Confirm the cash an attendant declared at the end of a shift.',
    scopable: true,
  },
  'parking_setup:manage': {
    group: 'parking',
    label: 'Manage parking setup',
    description: 'Edit rate plans, vehicle types, parking rules, and terminals.',
    scopable: false,
  },
  'parking_attendants:manage': {
    group: 'parking',
    label: 'Manage parking attendants',
    description: 'Create attendant logins, set their passwords, and turn them on or off.',
    scopable: false,
  },
  'reports:view': {
    group: 'insights',
    label: 'View reports',
    description: 'See collections, aging, occupancy, delinquency, revenue, and parking reports.',
    scopable: true,
  },
  'kit:use': {
    group: 'insights',
    label: 'Use Kit',
    description: 'Ask Kit about your records, run its checks, and download the documents it makes.',
    scopable: true,
  },
  'organization:view': {
    group: 'organization',
    label: 'View organization profile',
    description: 'See the company name, address, and logo.',
    scopable: false,
  },
  'organization:update': {
    group: 'organization',
    label: 'Edit organization profile',
    description: 'Change the company name, address, and logo.',
    scopable: false,
  },
  'settings:manage': {
    group: 'organization',
    label: 'Manage settings',
    description: 'Edit charge items, property types, and the late fee rule.',
    scopable: false,
  },
  'members:view': {
    group: 'team',
    label: 'View team',
    description: 'See the people in this organization.',
    scopable: false,
  },
  'members:invite': {
    group: 'team',
    label: 'Invite people',
    description: 'Add people to this organization.',
    scopable: false,
  },
  'members:update': {
    group: 'team',
    label: 'Change roles',
    description: "Change a team member's role.",
    scopable: false,
  },
  'members:deactivate': {
    group: 'team',
    label: 'Remove people',
    description: "Turn off a team member's access.",
    scopable: false,
  },
  'roles:view': {
    group: 'team',
    label: 'View roles',
    description: 'See each role and the permissions it grants.',
    scopable: false,
  },
  'roles:manage': {
    group: 'team',
    label: 'Manage roles',
    description: 'Create and edit custom roles.',
    scopable: false,
  },
};

/**
 * Exactly what a `member` reached through `@OrgRoles` before permissions,
 * plus `roles:view` for the catalog. Listed, not derived, so a new permission
 * starts as owner and admin only.
 */
const MEMBER_PERMISSIONS: readonly Permission[] = [
  'properties:view',
  'properties:manage',
  'units:view',
  'units:manage',
  'tenants:view',
  'tenants:manage',
  'leases:view',
  'leases:manage',
  'bills:view',
  'bills:manage',
  'soa:view',
  'soa:manage',
  'payments:view',
  'payment_submissions:view',
  'maintenance_requests:view',
  'maintenance_requests:manage',
  'parking:view',
  'parking_setup:manage',
  'reports:view',
  'kit:use',
  'organization:view',
  'settings:manage',
  'members:view',
  'roles:view',
];

type MutableStatement = Record<string, string[]>;

function mergeStatements(...statements: Readonly<Record<string, readonly string[]>>[]): MutableStatement {
  const merged: MutableStatement = {};
  for (const statement of statements) {
    for (const [area, actions] of Object.entries(statement)) {
      merged[area] = [...new Set([...(merged[area] ?? []), ...actions])];
    }
  }
  return merged;
}

function toStatement(permissions: readonly Permission[]): MutableStatement {
  const statement: MutableStatement = {};
  for (const permission of permissions) {
    const [area, action] = permission.split(':');
    (statement[area] ??= []).push(action);
  }
  return statement;
}

// Better Auth's own organization routes check its default resources
// (`member:update`, `invitation:create`, `organization:delete`, ...), so every
// role keeps its Better Auth defaults next to the app permissions. The app's
// `organization` actions join Better Auth's resource of the same name; its
// `members` area is separate from Better Auth's `member`.
export const organizationAc = createAccessControl(mergeStatements(defaultStatements, PERMISSION_STATEMENT));

export const ownerRole = organizationAc.newRole(mergeStatements(ownerAc.statements, PERMISSION_STATEMENT));

export const adminRole = organizationAc.newRole(mergeStatements(adminAc.statements, PERMISSION_STATEMENT));

export const memberRole = organizationAc.newRole(
  mergeStatements(memberAc.statements, toStatement(MEMBER_PERMISSIONS)),
);

const NO_ORGANIZATION_PERMISSIONS = {
  organization: [],
  member: [],
  invitation: [],
  team: [],
  ac: [],
} as const;

// Audience roles: Residence Care and the parking terminal. Never staff.
export const tenantRole = organizationAc.newRole({ ...NO_ORGANIZATION_PERMISSIONS });

export const parkingAttendantRole = organizationAc.newRole({ ...NO_ORGANIZATION_PERMISSIONS });

export const ORGANIZATION_ROLES = {
  owner: ownerRole,
  admin: adminRole,
  member: memberRole,
  [TENANT_ROLE]: tenantRole,
  [PARKING_ATTENDANT_ROLE]: parkingAttendantRole,
} satisfies Record<OrganizationMemberRole, Role>;

export const ROLE_METADATA: Record<OrganizationMemberRole, { label: string; description: string }> = {
  owner: { label: 'Owner', description: 'Every permission. Owns the organization.' },
  admin: { label: 'Admin', description: 'Every permission.' },
  member: {
    label: 'Member',
    description:
      'Day-to-day work. Recording, approving, and voiding payments, payment destinations, parking voids and shift confirmations, app logins, the team, and the organization profile stay with owners and admins.',
  },
  [TENANT_ROLE]: { label: 'Tenant', description: 'Residence Care app only. Cannot be given to staff.' },
  [PARKING_ATTENDANT_ROLE]: {
    label: 'Parking attendant',
    description: 'Parking terminal app only. Cannot be given to staff.',
  },
};

const ROLE_BY_NAME = new Map<string, Role>(Object.entries(ORGANIZATION_ROLES));

/**
 * Permissions a member role grants. Better Auth stores several roles as a
 * comma-separated list; any one of them granting a permission is enough, as in
 * its own `hasPermission`. Unknown role names grant nothing.
 */
export function permissionsOf(role: string | null | undefined): Permission[] {
  const roles = (role ?? '').split(',').flatMap((name) => ROLE_BY_NAME.get(name.trim()) ?? []);
  return ALL_PERMISSIONS.filter((permission) =>
    roles.some((granted) => granted.authorize(toStatement([permission])).success),
  );
}
