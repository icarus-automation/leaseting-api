import { adminAc, defaultStatements, memberAc, ownerAc } from 'better-auth/plugins/organization/access';

import {
  ALL_PERMISSIONS,
  ORGANIZATION_ROLES,
  PERMISSION_GROUPS,
  PERMISSION_METADATA,
  PERMISSION_STATEMENT,
  Permission,
  REPORT_PERMISSIONS,
  customRoleOf,
  permissionsOf,
  toStatement,
} from './permissions';
import {
  MEMBER_PERMISSIONS_BEFORE_SPLIT,
  PERMISSION_MOVES,
  PERMISSION_SPLITS,
  withMovedCodes,
  withSplitCodes,
} from './permission-splits.fixture';

/**
 * What the old `@OrgRoles(['owner', 'admin'])` lists kept from members, plus
 * team and role management and the audit log, which members never had.
 * Written as a deny list on purpose: permissions.ts grants member an allow
 * list, so the two cross-check.
 */
const OWNER_AND_ADMIN_ONLY: Permission[] = [
  'residents:manage_access',
  'bills:cancel',
  'payments:record',
  'payments:void',
  'payment_submissions:review',
  'payment_destinations:manage',
  'announcements:view',
  'announcements:manage',
  'parking:void',
  'parking_shifts:verify',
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
  'morning_brief:view',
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

  it('gives bill cancellation its own code: owners and admins hold it, members and Manage bills roles only when granted', () => {
    expect(PERMISSION_METADATA['bills:cancel']).toMatchObject({ group: 'billing', grantable: true });
    expect(permissionsOf('owner')).toContain('bills:cancel');
    expect(permissionsOf('admin')).toContain('bills:cancel');
    expect(permissionsOf('member')).not.toContain('bills:cancel');
    const roles = new Map([
      ['biller', customRoleOf('{"bills":["view","manage"]}')],
      ['canceller', customRoleOf('{"bills":["view","cancel"]}')],
    ]);
    expect(permissionsOf('biller', roles)).toEqual(['bills:view', 'bills:manage']);
    expect(permissionsOf('canceller', roles)).toEqual(['bills:view', 'bills:cancel']);
  });

  it('gives the morning brief its own code: owners and admins hold it, members and custom roles only when granted', () => {
    expect(PERMISSION_METADATA['morning_brief:view']).toMatchObject({
      group: 'insights',
      label: 'View morning brief',
      scopable: true,
      grantable: true,
    });
    expect(permissionsOf('owner')).toContain('morning_brief:view');
    expect(permissionsOf('admin')).toContain('morning_brief:view');
    expect(permissionsOf('member')).not.toContain('morning_brief:view');
    expect(permissionsOf('ops', new Map([['ops', customRoleOf('{"kit":["use"]}')]]))).not.toContain(
      'morning_brief:view',
    );
    expect(permissionsOf('ops', new Map([['ops', customRoleOf('{"morning_brief":["view"]}')]]))).toEqual([
      'morning_brief:view',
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

  it('keeps every code member held before the coarse codes were split', () => {
    const before = withSplitCodes(MEMBER_PERMISSIONS_BEFORE_SPLIT);

    expect(new Set(permissionsOf('member'))).toEqual(new Set(before));
  });

  it('gives owner and admin every part of every split code', () => {
    const parts = Object.values(PERMISSION_SPLITS).flat();

    for (const role of ['owner', 'admin'] as const) {
      expect(permissionsOf(role)).toEqual(expect.arrayContaining(parts));
    }
  });

  it('replaces each split code with catalog codes only, and drops the old code', () => {
    for (const [legacy, parts] of Object.entries(PERMISSION_SPLITS)) {
      expect(ALL_PERMISSIONS).not.toContain(legacy);
      expect(ALL_PERMISSIONS).toEqual(expect.arrayContaining([...parts]));
    }
    expect(REPORT_PERMISSIONS).toEqual(PERMISSION_SPLITS['reports:view']);
  });

  it('moves shift confirmation to parking_shifts:verify, held by owner and admin and not by member', () => {
    for (const [legacy, moved] of Object.entries(PERMISSION_MOVES)) {
      expect(ALL_PERMISSIONS).not.toContain(legacy);
      expect(ALL_PERMISSIONS).toEqual(expect.arrayContaining([...moved]));
    }
    expect(permissionsOf('owner')).toContain('parking_shifts:verify');
    expect(permissionsOf('admin')).toContain('parking_shifts:verify');
    expect(permissionsOf('member')).not.toContain('parking_shifts:verify');
    expect(PERMISSION_METADATA['parking_shifts:verify']).toMatchObject({ group: 'parking', grantable: true });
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

    it('grants parking reports alone, without any leasing or financial report', () => {
      const parkingReports = new Map([[CUSTOM_ROLE_ID, customRoleOf(JSON.stringify({ reports: ['view_parking'] }))]]);

      expect(permissionsOf(CUSTOM_ROLE_ID, parkingReports)).toEqual(['reports:view_parking']);
    });

    it('reads a backfilled statement, which still carries the old action, as the new codes only', () => {
      const backfilled = JSON.stringify({
        reports: ['view', ...PERMISSION_SPLITS['reports:view'].map((code) => code.split(':')[1])],
        settings: ['manage'],
        billing_setup: ['manage'],
        property_types: ['manage'],
        parking_setup: ['manage'],
        parking_rates: ['manage'],
        parking_terminals: ['manage'],
      });
      const roles = new Map([[CUSTOM_ROLE_ID, customRoleOf(backfilled)]]);

      expect(new Set(permissionsOf(CUSTOM_ROLE_ID, roles))).toEqual(
        new Set(withSplitCodes(['reports:view', 'settings:manage', 'parking_setup:manage'])),
      );
    });

    it('reads a role backfilled for verification, which still carries confirm_shift, as verify only', () => {
      const backfilled = JSON.stringify({ parking: ['view', 'confirm_shift'], parking_shifts: ['verify'] });
      const roles = new Map([[CUSTOM_ROLE_ID, customRoleOf(backfilled)]]);

      expect(permissionsOf(CUSTOM_ROLE_ID, roles)).toEqual(withMovedCodes(['parking:view', 'parking:confirm_shift']));
      expect(permissionsOf(CUSTOM_ROLE_ID, roles)).toEqual(['parking:view', 'parking_shifts:verify']);
    });

    it('grants verify on its own, without any other parking permission', () => {
      const verifier = new Map([[CUSTOM_ROLE_ID, customRoleOf(JSON.stringify({ parking_shifts: ['verify'] }))]]);

      expect(permissionsOf(CUSTOM_ROLE_ID, verifier)).toEqual(['parking_shifts:verify']);
    });

    it('grants nothing for a split code that was never backfilled', () => {
      const legacy = new Map([[CUSTOM_ROLE_ID, customRoleOf(JSON.stringify({ reports: ['view'], settings: ['manage'] }))]]);

      expect(permissionsOf(CUSTOM_ROLE_ID, legacy)).toEqual([]);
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
