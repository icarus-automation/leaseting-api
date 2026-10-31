export const ORGANIZATION_MEMBER_ROLES = [
  'owner',
  'admin',
  'member',
  'tenant',
  'parking_attendant',
] as const;

export type OrganizationMemberRole = (typeof ORGANIZATION_MEMBER_ROLES)[number];

export const TENANT_ROLE = 'tenant' satisfies OrganizationMemberRole;
export const PARKING_ATTENDANT_ROLE = 'parking_attendant' satisfies OrganizationMemberRole;

/** Every other role, custom roles included, is staff. */
export const DEDICATED_APP_ROLES: OrganizationMemberRole[] = [TENANT_ROLE, PARKING_ATTENDANT_ROLE];
export const FINANCIAL_MUTATION_ROLES: OrganizationMemberRole[] = ['owner', 'admin'];

/** One of the five built-in roles. Any other role name is a custom role's id. */
export function isSystemRole(role: string): role is OrganizationMemberRole {
  return (ORGANIZATION_MEMBER_ROLES as readonly string[]).includes(role);
}

export type Audience = 'staff' | 'tenant' | 'parking';

export type DedicatedAppAudience = Exclude<Audience, 'staff'>;

const ROLE_AUDIENCE: Record<OrganizationMemberRole, Audience> = {
  owner: 'staff',
  admin: 'staff',
  member: 'staff',
  [TENANT_ROLE]: 'tenant',
  [PARKING_ATTENDANT_ROLE]: 'parking',
};

export function audienceOf(role: string | null | undefined): Audience {
  if (!role) return 'staff';
  return ROLE_AUDIENCE[role as OrganizationMemberRole] ?? 'staff';
}

/**
 * True for a role that belongs to a single-purpose app rather than the staff
 * web client. Such an account has exactly one organization, so its membership
 * pins the session's active organization and its client never calls
 * `organization/set-active`.
 */
export function isDedicatedAppRole(role: string | null | undefined): boolean {
  return audienceOf(role) !== 'staff';
}

export const PARKING_SESSION_LIFETIME_SECONDS = 60 * 60 * 24 * 30;

export const INVITATION_LIFETIME_SECONDS = 60 * 60 * 24 * 7;

export const DEACTIVATED_MEMBER_MESSAGE =
  'Your access to this organization has been turned off. Ask its owner or an admin to turn it back on.';

export const AUDIENCE_REJECTION: Record<DedicatedAppAudience, string> = {
  tenant: 'Use the Residence Care mobile app.',
  parking: 'Use the Leaseting Parking Terminal.',
};

export const STAFF_MOBILE_REJECTION = 'Staff accounts cannot use Residence Care.';
