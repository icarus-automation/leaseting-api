import { createAccessControl } from 'better-auth/plugins/access';
import type { Role } from 'better-auth/plugins/access';
import { adminAc, defaultStatements, memberAc, ownerAc } from 'better-auth/plugins/organization/access';

import { OrganizationMemberRole, PARKING_ATTENDANT_ROLE, RESIDENT_ROLE } from './organization-roles';

/**
 * Every staff permission, as `area: actions`. A permission code is
 * `area:action`, e.g. `payments:void`. This file is the single source of
 * truth: add the action here, describe it in PERMISSION_METADATA (the
 * compiler insists), decide whether custom roles may hold it, and decide which
 * system roles hold it.
 */
export const PERMISSION_STATEMENT = {
  properties: ['view', 'manage'],
  units: ['view', 'manage'],
  property_types: ['manage'],
  residents: ['view', 'manage', 'manage_access', 'view_documents'],
  leases: ['view', 'manage'],
  bills: ['view', 'manage', 'cancel'],
  soa: ['view', 'manage'],
  billing_setup: ['manage'],
  payments: ['view', 'record', 'void'],
  payment_submissions: ['view', 'review'],
  payment_destinations: ['manage'],
  maintenance_requests: ['view', 'manage'],
  announcements: ['view', 'manage'],
  parking: ['view', 'void'],
  parking_shifts: ['verify'],
  parking_passes: ['sell', 'administer'],
  parking_rates: ['manage'],
  parking_terminals: ['manage'],
  parking_attendants: ['manage'],
  reports: [
    'view_collections',
    'view_aging',
    'view_occupancy',
    'view_delinquency',
    'view_revenue',
    'view_deposits',
    'view_parking',
  ],
  kit: ['use'],
  morning_brief: ['view'],
  organization: ['view', 'update'],
  members: ['view', 'invite', 'update', 'deactivate'],
  roles: ['view', 'manage'],
  audit_log: ['view'],
} as const;

type PermissionStatement = typeof PERMISSION_STATEMENT;

export type PermissionArea = keyof PermissionStatement;

export type Permission = {
  [Area in PermissionArea]: `${Area}:${PermissionStatement[Area][number]}`;
}[PermissionArea];

export const ALL_PERMISSIONS: readonly Permission[] = Object.entries(PERMISSION_STATEMENT).flatMap(
  ([area, actions]) => actions.map((action) => `${area}:${action}` as Permission),
);

export function isPermission(code: string): code is Permission {
  return (ALL_PERMISSIONS as readonly string[]).includes(code);
}

/** UI sections, in display order. */
export const PERMISSION_GROUPS = [
  { id: 'properties', label: 'Properties' },
  { id: 'residents', label: 'Tenants and leases' },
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
  /**
   * Property-bound: what it reaches narrows to a person's properties when they
   * have property limits. Organization-wide codes stay whole, though a record
   * tied to a property (a parking terminal) still follows the limits.
   */
  scopable: boolean;
  /**
   * A custom role may hold it. Team administration is not grantable: it maps
   * onto Better Auth's own member, invitation and role checks, which only the
   * owner and admin roles pass.
   */
  grantable: boolean;
}

export const PERMISSION_METADATA: Record<Permission, PermissionMetadata> = {
  'properties:view': {
    group: 'properties',
    label: 'View properties',
    description: 'See properties, floors, floor plans, and property types.',
    scopable: true,
    grantable: true,
  },
  'properties:manage': {
    group: 'properties',
    label: 'Manage properties',
    description: 'Add, edit, archive, and restore properties and their floors.',
    scopable: true,
    grantable: true,
  },
  'units:view': {
    group: 'properties',
    label: 'View units',
    description: 'See units, their status, and their rent rates.',
    scopable: true,
    grantable: true,
  },
  'units:manage': {
    group: 'properties',
    label: 'Manage units',
    description: 'Add, edit, archive, and restore units.',
    scopable: true,
    grantable: true,
  },
  'property_types:manage': {
    group: 'properties',
    label: 'Manage property types',
    description: 'Add, edit, archive, and restore the property types used when adding a property.',
    scopable: false,
    grantable: true,
  },
  'residents:view': {
    group: 'residents',
    label: 'View tenants',
    description: 'See tenant profiles, payment risk, and Residence Care access.',
    scopable: true,
    grantable: true,
  },
  'residents:manage': {
    group: 'residents',
    label: 'Manage tenants',
    description: 'Add, edit, archive, and restore tenants, and upload or delete their documents.',
    scopable: true,
    grantable: true,
  },
  'residents:manage_access': {
    group: 'residents',
    label: 'Manage Residence Care access',
    description: "Turn on, reset, disable, or restore a tenant's Residence Care login.",
    scopable: true,
    grantable: true,
  },
  'residents:view_documents': {
    group: 'residents',
    label: 'View tenant documents',
    description: 'Open and download files on a tenant profile.',
    scopable: true,
    grantable: true,
  },
  'leases:view': {
    group: 'residents',
    label: 'View leases',
    description: 'See leases and move-in onboardings.',
    scopable: true,
    grantable: true,
  },
  'leases:manage': {
    group: 'residents',
    label: 'Manage leases',
    description:
      'Create, edit, and terminate leases, and run move-in onboardings. Finishing an onboarding posts the opening bills and move-in payments.',
    scopable: true,
    grantable: true,
  },
  'bills:view': {
    group: 'billing',
    label: 'View bills',
    description: 'See bills, billing totals, charge items, and the late fee rule.',
    scopable: true,
    grantable: true,
  },
  'bills:manage': {
    group: 'billing',
    label: 'Manage bills',
    description:
      'Create and edit bills, scan bill photos, text payment reminders, and run rent, late fee, and utility billing.',
    scopable: true,
    grantable: true,
  },
  'bills:cancel': {
    group: 'billing',
    label: 'Cancel bills',
    description:
      'Cancel an unpaid bill with a reason. It stays on record as cancelled, with who cancelled it and when, and is no longer owed.',
    scopable: true,
    grantable: true,
  },
  'soa:view': {
    group: 'billing',
    label: 'View statements of account',
    description: 'See and download statements of account.',
    scopable: true,
    grantable: true,
  },
  'soa:manage': {
    group: 'billing',
    label: 'Send statements of account',
    description: 'Generate statements of account and text them to tenants.',
    scopable: true,
    grantable: true,
  },
  'billing_setup:manage': {
    group: 'billing',
    label: 'Manage charge items and late fees',
    description: 'Add, edit, archive, and restore charge items, and change the default late fee rule.',
    scopable: false,
    grantable: true,
  },
  'payments:view': {
    group: 'payments',
    label: 'View payments',
    description: 'See payments, proof of payment, and the accounts tenants pay into.',
    scopable: true,
    grantable: true,
  },
  'payments:record': {
    group: 'payments',
    label: 'Record payments',
    description: 'Record money received against a bill.',
    scopable: true,
    grantable: true,
  },
  'payments:void': {
    group: 'payments',
    label: 'Void payments',
    description: 'Reverse a confirmed payment. The payment and the reason stay in its history.',
    scopable: true,
    grantable: true,
  },
  'payment_submissions:view': {
    group: 'payments',
    label: 'View payment submissions',
    description: 'See payments tenants report through Residence Care, with their proof.',
    scopable: true,
    grantable: true,
  },
  'payment_submissions:review': {
    group: 'payments',
    label: 'Review payment submissions',
    description: 'Approve or reject payments tenants report through Residence Care.',
    scopable: true,
    grantable: true,
  },
  'payment_destinations:manage': {
    group: 'payments',
    label: 'Manage payment destinations',
    description: 'Add, edit, and reorder the accounts and wallets tenants pay into.',
    scopable: true,
    grantable: true,
  },
  'maintenance_requests:view': {
    group: 'maintenance',
    label: 'View maintenance requests',
    description: 'See maintenance requests from tenants, with their photos, replies, and internal notes.',
    scopable: true,
    grantable: true,
  },
  'maintenance_requests:manage': {
    group: 'maintenance',
    label: 'Handle maintenance requests',
    description: 'Start, resolve, cancel, and reopen maintenance requests, reply to tenants, and add internal notes.',
    scopable: true,
    grantable: true,
  },
  'announcements:view': {
    group: 'residents',
    label: 'View building notices',
    description: 'See the notices tenants get in Residence Care, and drafts not published yet.',
    scopable: true,
    grantable: true,
  },
  'announcements:manage': {
    group: 'residents',
    label: 'Manage building notices',
    description: 'Write, edit, publish, and remove the notices tenants get in Residence Care.',
    scopable: true,
    grantable: true,
  },
  'parking:view': {
    group: 'parking',
    label: 'View parking',
    description: 'See parking sessions, shifts, terminals, rate plans, vehicle types, and parking rules.',
    scopable: true,
    grantable: true,
  },
  'parking:void': {
    group: 'parking',
    label: 'Void parking sessions',
    description: 'Cancel a parking session. The reason stays on record.',
    scopable: true,
    grantable: true,
  },
  'parking_shifts:verify': {
    group: 'parking',
    label: 'Verify shift cash',
    description:
      'Count the cash an attendant hands over at the end of a shift and record it against what they declared. A verified shift is final.',
    scopable: true,
    grantable: true,
  },
  'parking_passes:sell': {
    group: 'parking',
    label: 'Sell parking passes',
    description: 'Sell and renew a monthly pass, and record the payment.',
    scopable: true,
    grantable: true,
  },
  'parking_passes:administer': {
    group: 'parking',
    label: 'Administer parking passes',
    description: 'Change a pass plate or card, end a pass, and refund a pass payment.',
    scopable: true,
    grantable: true,
  },
  'parking_rates:manage': {
    group: 'parking',
    label: 'Manage parking rates',
    description: 'Edit rate plans, vehicle types, parking rules, and monthly pass prices.',
    scopable: false,
    grantable: true,
  },
  'parking_terminals:manage': {
    group: 'parking',
    label: 'Manage parking terminals',
    description: 'Add, rename, and remove the terminals attendants sign in on.',
    scopable: false,
    grantable: true,
  },
  'parking_attendants:manage': {
    group: 'parking',
    label: 'Manage parking attendants',
    description: 'Create attendant logins, set their passwords, and turn them on or off.',
    scopable: false,
    grantable: true,
  },
  'reports:view_collections': {
    group: 'insights',
    label: 'View collections report',
    description: 'See what was billed and collected each month.',
    scopable: true,
    grantable: true,
  },
  'reports:view_aging': {
    group: 'insights',
    label: 'View aging reports',
    description: 'See AR aging and the unpaid bills list, by days overdue.',
    scopable: true,
    grantable: true,
  },
  'reports:view_occupancy': {
    group: 'insights',
    label: 'View occupancy report',
    description: 'See occupied and vacant units per property.',
    scopable: true,
    grantable: true,
  },
  'reports:view_delinquency': {
    group: 'insights',
    label: 'View delinquency report',
    description: 'See tenants with repeat overdue bills, and the reminders already sent.',
    scopable: true,
    grantable: true,
  },
  'reports:view_revenue': {
    group: 'insights',
    label: 'View revenue by tenant',
    description: 'See charges and payments in a period, grouped by tenant.',
    scopable: true,
    grantable: true,
  },
  'reports:view_deposits': {
    group: 'insights',
    label: 'View deposits held',
    description: 'See refundable deposits still held, per tenant and lease.',
    scopable: true,
    grantable: true,
  },
  'reports:view_parking': {
    group: 'insights',
    label: 'View parking reports',
    description: 'See parking revenue, shift cash variance, voided stays, and monthly pass reports.',
    scopable: true,
    grantable: true,
  },
  'kit:use': {
    group: 'insights',
    label: 'Use Kit',
    description: 'Ask Kit about your records, run its checks, and download the documents it makes.',
    scopable: true,
    grantable: true,
  },
  'morning_brief:view': {
    group: 'insights',
    label: 'View morning brief',
    description: "See Kit's morning brief on the Dashboard: what needs attention today at each property.",
    scopable: true,
    grantable: true,
  },
  'organization:view': {
    group: 'organization',
    label: 'View organization profile',
    description: 'See the company name, address, logo, and privacy notice.',
    scopable: false,
    grantable: true,
  },
  'organization:update': {
    group: 'organization',
    label: 'Edit organization profile',
    description: 'Change the company name, address, contact email, and logo, and publish a new privacy notice.',
    scopable: false,
    grantable: true,
  },
  'members:view': {
    group: 'team',
    label: 'View team',
    description: 'See the people in this organization.',
    scopable: false,
    grantable: true,
  },
  'members:invite': {
    group: 'team',
    label: 'Invite people',
    description: 'Add people to this organization.',
    scopable: false,
    grantable: false,
  },
  'members:update': {
    group: 'team',
    label: 'Change roles',
    description: "Change a team member's role.",
    scopable: false,
    grantable: false,
  },
  'members:deactivate': {
    group: 'team',
    label: 'Remove people',
    description: "Turn off a team member's access.",
    scopable: false,
    grantable: false,
  },
  'roles:view': {
    group: 'team',
    label: 'View roles',
    description: 'See each role and the permissions it grants.',
    scopable: false,
    grantable: true,
  },
  'roles:manage': {
    group: 'team',
    label: 'Manage roles',
    description: 'Create, edit, and delete custom roles.',
    scopable: false,
    grantable: false,
  },
  'audit_log:view': {
    group: 'team',
    label: 'View audit log',
    description: 'See who changed records across the organization, and when.',
    scopable: false,
    grantable: true,
  },
};

/** Every report code. A page or link for the Reports area opens with any one of them. */
export const REPORT_PERMISSIONS = ALL_PERMISSIONS.filter((code) => code.startsWith('reports:'));

/**
 * Exactly what a `member` reached through `@OrgRoles` before permissions,
 * plus `roles:view` for the catalog. Listed, not derived, so a new permission
 * starts as owner and admin only. A code split into finer ones (reports:view,
 * settings:manage, parking_setup:manage) left every one of its parts here.
 */
const MEMBER_PERMISSIONS: readonly Permission[] = [
  'properties:view',
  'properties:manage',
  'units:view',
  'units:manage',
  'property_types:manage',
  'residents:view',
  'residents:manage',
  'leases:view',
  'leases:manage',
  'bills:view',
  'bills:manage',
  'soa:view',
  'soa:manage',
  'billing_setup:manage',
  'payments:view',
  'payment_submissions:view',
  'maintenance_requests:view',
  'maintenance_requests:manage',
  'parking:view',
  'parking_rates:manage',
  'parking_terminals:manage',
  ...REPORT_PERMISSIONS,
  'kit:use',
  'organization:view',
  'members:view',
  'roles:view',
];

/**
 * What one parking attendant's account may be given. Their role grants nothing, and
 * AudienceGuard still keeps them off every route that does not allow the parking audience.
 */
export const PARKING_ATTENDANT_PERMISSIONS: readonly Permission[] = ['parking_passes:administer'];

/** The codes stored on a membership that count: only an attendant takes any. */
export function grantedPermissionsOf(role: string | null | undefined, stored: readonly string[]): Permission[] {
  if (role !== PARKING_ATTENDANT_ROLE) return [];
  return PARKING_ATTENDANT_PERMISSIONS.filter((code) => stored.includes(code));
}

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

/** The Better Auth statement that grants exactly these permissions. */
export function toStatement(permissions: readonly Permission[]): MutableStatement {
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
export const residentRole = organizationAc.newRole({ ...NO_ORGANIZATION_PERMISSIONS });

export const parkingAttendantRole = organizationAc.newRole({ ...NO_ORGANIZATION_PERMISSIONS });

export const ORGANIZATION_ROLES = {
  owner: ownerRole,
  admin: adminRole,
  member: memberRole,
  [RESIDENT_ROLE]: residentRole,
  [PARKING_ATTENDANT_ROLE]: parkingAttendantRole,
} satisfies Record<OrganizationMemberRole, Role>;

export const ROLE_METADATA: Record<OrganizationMemberRole, { label: string; description: string }> = {
  owner: { label: 'Owner', description: 'Every permission. Owns the organization.' },
  admin: { label: 'Admin', description: 'Every permission.' },
  member: {
    label: 'Member',
    description:
      'Day-to-day work. Recording, approving, and voiding payments, payment destinations, building notices, parking voids, shift cash verification, app logins, the team, and the organization profile stay with owners and admins.',
  },
  [RESIDENT_ROLE]: { label: 'Resident', description: 'Residence Care app only. Cannot be given to staff.' },
  [PARKING_ATTENDANT_ROLE]: {
    label: 'Parking attendant',
    description: 'Parking terminal app only. Cannot be given to staff.',
  },
};

const ROLE_BY_NAME = new Map<string, Role>(Object.entries(ORGANIZATION_ROLES));

const NO_CUSTOM_ROLES: ReadonlyMap<string, Role> = new Map();

/** The role names in a member's role value. Better Auth stores several as a comma-separated list. */
export function roleNamesOf(role: string | null | undefined): string[] {
  return (role ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
}

function isStatement(value: unknown): value is MutableStatement {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  return Object.values(value).every(
    (actions) => Array.isArray(actions) && actions.every((action) => typeof action === 'string'),
  );
}

/**
 * The role a custom role's stored statement describes, built on the same
 * access control as the system roles, the way Better Auth's own
 * `hasPermission` builds it. An unreadable statement grants nothing.
 */
export function customRoleOf(permission: string): Role {
  let statement: unknown = null;
  try {
    statement = JSON.parse(permission);
  } catch {
    // Falls through to an empty role.
  }
  return organizationAc.newRole(isStatement(statement) ? statement : {});
}

/** The catalog permissions any of `roles` grants, in catalog order. */
export function permissionsGrantedBy(roles: readonly Role[]): Permission[] {
  return ALL_PERMISSIONS.filter((permission) =>
    roles.some((granted) => granted.authorize(toStatement([permission])).success),
  );
}

/**
 * Permissions a member role grants. Better Auth stores several roles as a
 * comma-separated list; any one of them granting a permission is enough, as in
 * its own `hasPermission`. A custom role is found in `customRoles` under the
 * name members hold; any other unknown name grants nothing.
 */
export function permissionsOf(
  role: string | null | undefined,
  customRoles: ReadonlyMap<string, Role> = NO_CUSTOM_ROLES,
): Permission[] {
  return permissionsGrantedBy(
    roleNamesOf(role).flatMap((name) => ROLE_BY_NAME.get(name) ?? customRoles.get(name) ?? []),
  );
}
