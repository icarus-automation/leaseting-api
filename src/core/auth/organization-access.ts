import { createAccessControl } from 'better-auth/plugins/access';
import { adminAc, defaultStatements, memberAc, ownerAc } from 'better-auth/plugins/organization/access';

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

const noStaffPermissions = {
  organization: [],
  member: [],
  invitation: [],
  team: [],
  ac: [],
} as const;

export const tenantRole = organizationAc.newRole({ ...noStaffPermissions });

export const parkingAttendantRole = organizationAc.newRole({ ...noStaffPermissions });
