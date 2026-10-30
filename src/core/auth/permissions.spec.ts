import { adminAc, defaultStatements, memberAc, ownerAc } from 'better-auth/plugins/organization/access';

import {
  ALL_PERMISSIONS,
  ORGANIZATION_ROLES,
  PERMISSION_GROUPS,
  PERMISSION_METADATA,
  PERMISSION_STATEMENT,
  Permission,
  permissionsOf,
} from './permissions';

/**
 * What the old `@OrgRoles(['owner', 'admin'])` lists kept from members, plus
 * team and role management, which members never had. Written as a deny list
 * on purpose: permissions.ts grants member an allow list, so the two cross-check.
 */
const OWNER_AND_ADMIN_ONLY: Permission[] = [
  'tenants:manage_access',
  'payments:record',
  'payments:void',
  'payment_submissions:review',
  'payment_destinations:manage',
  'parking:void',
  'parking:confirm_shift',
  'parking_attendants:manage',
  'organization:update',
  'members:invite',
  'members:update',
  'members:deactivate',
  'roles:manage',
];

describe('permission catalog', () => {
  it('lists every statement action as an area:action code', () => {
    const codes = Object.entries(PERMISSION_STATEMENT).flatMap(([area, actions]) =>
      actions.map((action) => `${area}:${action}`),
    );

    expect(ALL_PERMISSIONS).toEqual(codes);
    expect(new Set(ALL_PERMISSIONS).size).toBe(ALL_PERMISSIONS.length);
  });

  it('describes every permission and nothing else', () => {
    expect(Object.keys(PERMISSION_METADATA).sort()).toEqual([...ALL_PERMISSIONS].sort());
  });

  it('gives every permission a label, a description, a known group and a scope flag', () => {
    const groupIds: string[] = PERMISSION_GROUPS.map((group) => group.id);

    for (const permission of ALL_PERMISSIONS) {
      const metadata = PERMISSION_METADATA[permission];
      expect(metadata.label.trim()).not.toBe('');
      expect(metadata.description.trim()).not.toBe('');
      expect(groupIds).toContain(metadata.group);
      expect(typeof metadata.scopable).toBe('boolean');
    }
  });

  it('leaves no group empty', () => {
    for (const group of PERMISSION_GROUPS) {
      expect(ALL_PERMISSIONS.some((permission) => PERMISSION_METADATA[permission].group === group.id)).toBe(true);
    }
  });
});

describe('system roles', () => {
  it('gives owner and admin every permission', () => {
    expect(permissionsOf('owner')).toEqual(ALL_PERMISSIONS);
    expect(permissionsOf('admin')).toEqual(ALL_PERMISSIONS);
  });

  it('gives member everything except the owner and admin only permissions', () => {
    expect(permissionsOf('member')).toEqual(
      ALL_PERMISSIONS.filter((permission) => !OWNER_AND_ADMIN_ONLY.includes(permission)),
    );
  });

  it('gives the dedicated app roles nothing in the organization', () => {
    for (const role of ['tenant', 'parking_attendant'] as const) {
      expect(permissionsOf(role)).toEqual([]);
      expect(Object.values(ORGANIZATION_ROLES[role].statements).flat()).toEqual([]);
    }
  });

  it("keeps Better Auth's defaults, which its own organization routes check", () => {
    const betterAuthDefaults = [
      ['owner', ownerAc],
      ['admin', adminAc],
      ['member', memberAc],
    ] as const;

    const mismatches = betterAuthDefaults.flatMap(([name, betterAuthRole]) =>
      Object.entries(defaultStatements).flatMap(([resource, actions]) =>
        actions
          .filter((action) => {
            const request = { [resource]: [action] } as never;
            return (
              ORGANIZATION_ROLES[name].authorize(request).success !== betterAuthRole.authorize(request).success
            );
          })
          .map((action) => `${name} ${resource}:${action}`),
      ),
    );

    expect(mismatches).toEqual([]);
  });
});

describe('permissionsOf', () => {
  it('combines the roles of a comma-separated role list', () => {
    expect(permissionsOf('member, tenant')).toEqual(permissionsOf('member'));
    expect(permissionsOf('member,admin')).toEqual(ALL_PERMISSIONS);
  });

  it('grants nothing to a missing or unknown role', () => {
    for (const role of [null, undefined, '', 'superuser', '__proto__', 'constructor']) {
      expect(permissionsOf(role)).toEqual([]);
    }
  });
});
