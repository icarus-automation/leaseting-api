import { adminAc, defaultStatements, memberAc, ownerAc } from 'better-auth/plugins/organization/access';

import {
  ALL_PERMISSIONS,
  ORGANIZATION_ROLES,
  PERMISSION_GROUPS,
  PERMISSION_METADATA,
  PERMISSION_STATEMENT,
  Permission,
  customRoleOf,
  permissionsOf,
  toStatement,
} from './permissions';

/**
 * What the old `@OrgRoles(['owner', 'admin'])` lists kept from members, plus
 * team and role management and the audit log, which members never had.
 * Written as a deny list on purpose: permissions.ts grants member an allow
 * list, so the two cross-check.
 */
const OWNER_AND_ADMIN_ONLY: Permission[] = [
  'residents:manage_access',
  'payments:record',
  'payments:void',
  'payment_submissions:review',
  'payment_destinations:manage',
  'parking:void',
  'parking:confirm_shift',
  'parking_passes:sell',
  'parking_passes:administer',
  'parking_attendants:manage',
  'organization:update',
  'members:invite',
  'members:update',
  'members:deactivate',
  'roles:manage',
  'audit_log:view',
  'residents:view_documents',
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

  it('gives every permission a label, a description, a known group, a scope flag and a grant flag', () => {
    const groupIds: string[] = PERMISSION_GROUPS.map((group) => group.id);

    for (const permission of ALL_PERMISSIONS) {
      const metadata = PERMISSION_METADATA[permission];
      expect(metadata.label.trim()).not.toBe('');
      expect(metadata.description.trim()).not.toBe('');
      expect(groupIds).toContain(metadata.group);
      expect(typeof metadata.scopable).toBe('boolean');
      expect(typeof metadata.grantable).toBe('boolean');
    }
  });

  it('keeps every non-grantable code with owners and admins only', () => {
    const notGrantable = ALL_PERMISSIONS.filter((permission) => !PERMISSION_METADATA[permission].grantable);

    expect(notGrantable.every((permission) => OWNER_AND_ADMIN_ONLY.includes(permission))).toBe(true);
  });

  it('gives the audit log its own code, which owners and admins hold and a custom role may hold', () => {
    expect(PERMISSION_METADATA['audit_log:view']).toMatchObject({ group: 'team', scopable: false, grantable: true });
    expect(permissionsOf('owner')).toContain('audit_log:view');
    expect(permissionsOf('admin')).toContain('audit_log:view');
    expect(permissionsOf('member')).not.toContain('audit_log:view');
    expect(permissionsOf('auditor', new Map([['auditor', customRoleOf('{"audit_log":["view"]}')]]))).toEqual([
      'audit_log:view',
    ]);
  });

  it('lets owners and admins open tenant documents, and a custom role only when its statement includes the code', () => {
    expect(PERMISSION_METADATA['residents:view_documents']).toMatchObject({
      group: 'residents',
      scopable: true,
      grantable: true,
    });
    expect(permissionsOf('owner')).toContain('residents:view_documents');
    expect(permissionsOf('admin')).toContain('residents:view_documents');
    expect(permissionsOf('member')).not.toContain('residents:view_documents');
    expect(
      permissionsOf('clerk', new Map([['clerk', customRoleOf('{"residents":["view_documents"]}')]])),
    ).toEqual(['residents:view_documents']);
    expect(
      permissionsOf('clerk', new Map([['clerk', customRoleOf('{"residents":["view"]}')]])),
    ).not.toContain('residents:view_documents');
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
    for (const role of ['resident', 'parking_attendant'] as const) {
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

  describe('with custom roles', () => {
    const CUSTOM_ROLE_ID = '6f1c2a9e-4b7d-4c1e-9a3f-2d8b5e7c1a40';
    const leasing: Permission[] = ['residents:view', 'leases:view', 'leases:manage'];
    const customRoles = new Map([[CUSTOM_ROLE_ID, customRoleOf(JSON.stringify(toStatement(leasing)))]]);

    it('grants exactly the codes the stored statement lists, in catalog order', () => {
      expect(permissionsOf(CUSTOM_ROLE_ID, customRoles)).toEqual(leasing);
      expect(permissionsOf(CUSTOM_ROLE_ID)).toEqual([]);
    });

    it('combines with a system role in a comma-separated list', () => {
      expect(permissionsOf(`${CUSTOM_ROLE_ID}, tenant`, customRoles)).toEqual(leasing);
      expect(permissionsOf(`${CUSTOM_ROLE_ID},admin`, customRoles)).toEqual(ALL_PERMISSIONS);
    });

    it("never lets a stored statement shadow a system role's name", () => {
      const shadow = new Map([['member', customRoleOf(JSON.stringify({ payments: ['void'] }))]]);

      expect(permissionsOf('member', shadow)).toEqual(permissionsOf('member'));
    });

    it('grants no code for Better Auth defaults, unknown actions, or an unreadable statement', () => {
      for (const permission of [
        JSON.stringify({ ac: ['create'], member: ['update'], invitation: ['create'] }),
        JSON.stringify({ bills: ['fly'] }),
        JSON.stringify({ bills: 'view' }),
        JSON.stringify(['bills:view']),
        '{not json',
      ]) {
        expect(permissionsOf(CUSTOM_ROLE_ID, new Map([[CUSTOM_ROLE_ID, customRoleOf(permission)]]))).toEqual([]);
      }
    });
  });
});
