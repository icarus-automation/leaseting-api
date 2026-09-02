import { createAccessControl } from 'better-auth/plugins/access';
import { adminAc, defaultStatements, memberAc, ownerAc } from 'better-auth/plugins/organization/access';

/**
 * Better Auth organization access control. `tenant` (Residence Care) and
 * `parking_attendant` (parking terminal) are single-purpose app roles with no
 * staff permissions. Owner/admin/member keep the plugin defaults so existing
 * organization/member/invitation APIs do not silently lose capability.
 */
const statement = {
  ...defaultStatements,
} as const;

export const organizationAc = createAccessControl(statement);

export const ownerRole = organizationAc.newRole({
  ...ownerAc.statements,
});

export const adminRole = organizationAc.newRole({
  ...adminAc.statements,
});

export const memberRole = organizationAc.newRole({
  ...memberAc.statements,
});

/** No organization-management permissions at all. Both dedicated app roles share it. */
const noStaffPermissions = {
  organization: [],
  member: [],
  invitation: [],
  team: [],
  ac: [],
} as const;

export const tenantRole = organizationAc.newRole({ ...noStaffPermissions });

export const parkingAttendantRole = organizationAc.newRole({ ...noStaffPermissions });
