import { PARKING_ATTENDANT_ROLE, PARKING_SESSION_LIFETIME_SECONDS, isDedicatedAppRole } from './organization-roles';

export interface SessionMembership {
  organizationId: string;
  role: string;
}

/**
 * Residence Care and the parking terminal never call organization/set-active,
 * so their one membership pins the session. A dedicated-app role wins over a
 * preferred organization: those accounts have exactly one organization.
 * `preferredOrganizationId` is set only when this request accepted an
 * invitation, so the new session lands in that organization even if the
 * person already belongs to another. Only the parking terminal overrides
 * the expiry; the bearer token carries the session, so the cookie maxAge
 * (still the global default) does not apply to it.
 */
export function pinSessionData<T extends { activeOrganizationId?: string | null; expiresAt: Date }>(
  session: T,
  memberships: SessionMembership[],
  preferredOrganizationId?: string,
  now = Date.now(),
): { data: T } {
  const dedicated = memberships.find((membership) => isDedicatedAppRole(membership.role));
  const activeOrganizationId =
    dedicated?.organizationId ??
    preferredOrganizationId ??
    (memberships.length === 1 ? memberships[0].organizationId : session.activeOrganizationId);
  const isParking = dedicated?.role === PARKING_ATTENDANT_ROLE;

  return {
    data: {
      ...session,
      activeOrganizationId,
      ...(isParking && { expiresAt: new Date(now + PARKING_SESSION_LIFETIME_SECONDS * 1000) }),
    },
  };
}
