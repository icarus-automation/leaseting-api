/**
 * Organization-plugin member roles and the client application each one belongs to.
 *
 * Single source of truth: `auth.ts` registers these role keys with Better Auth,
 * `AudienceGuard` default-denies every non-staff role from staff endpoints, and
 * `/users/me` reports the audience so a client can reject a session that belongs
 * to a different app instead of leaving the user on a screen that 403s.
 *
 * Roles are lowercase to match Better Auth's own role keys (`owner`, `admin`,
 * `member`); the column is a plain string, so the value here IS the contract.
 */
export const ORGANIZATION_MEMBER_ROLES = [
  'owner',
  'admin',
  'member',
  'tenant',
  'parking_attendant',
] as const;

export type OrganizationMemberRole = (typeof ORGANIZATION_MEMBER_ROLES)[number];

/** Residence Care only — no staff permissions. */
export const TENANT_ROLE = 'tenant' satisfies OrganizationMemberRole;
/** Parking terminal only — no staff permissions. */
export const PARKING_ATTENDANT_ROLE = 'parking_attendant' satisfies OrganizationMemberRole;

export const STAFF_ROLES: OrganizationMemberRole[] = ['owner', 'admin', 'member'];
export const FINANCIAL_MUTATION_ROLES: OrganizationMemberRole[] = ['owner', 'admin'];

/**
 * Which client application a role signs in to. `staff` is the web client;
 * every other audience is a single-purpose app with its own login.
 */
export type Audience = 'staff' | 'tenant' | 'parking';

/** Audiences that are locked out of the staff web client and its endpoints. */
export type DedicatedAppAudience = Exclude<Audience, 'staff'>;

const ROLE_AUDIENCE: Record<OrganizationMemberRole, Audience> = {
  owner: 'staff',
  admin: 'staff',
  member: 'staff',
  [TENANT_ROLE]: 'tenant',
  [PARKING_ATTENDANT_ROLE]: 'parking',
};

/** Unknown roles read as `staff`: a new staff role must not silently lose access. */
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

/**
 * How long a parking terminal session lives before the guard has to sign in
 * again. Longer than Better Auth's 7-day default because the handheld lives at
 * a gate: a guard who has to find an admin to get back in is a guard who is not
 * raising the barrier. Better Auth still refreshes a session used in the last
 * week of its life, so a terminal in daily use never signs itself out; one left
 * in a drawer stops working.
 *
 * Every other audience keeps the default, so `rememberMe: false` in the web
 * client still means a short session.
 */
export const PARKING_SESSION_LIFETIME_SECONDS = 60 * 60 * 24 * 30;

/** Where a session that does not belong to the staff web client should go instead. */
export const AUDIENCE_REJECTION: Record<DedicatedAppAudience, string> = {
  tenant: 'Use the Residence Care mobile app.',
  parking: 'Use the Leaseting Parking Terminal.',
};

/** The mirror image: a staff account reaching a Residence Care-only surface. */
export const STAFF_MOBILE_REJECTION = 'Staff accounts cannot use Residence Care.';
