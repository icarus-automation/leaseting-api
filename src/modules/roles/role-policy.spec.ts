import { HttpException } from '@nestjs/common';

import { ALL_PERMISSIONS, Permission, permissionsOf } from '../../core/auth/permissions';
import {
  ROLE_ERROR_CODES,
  ROLE_NAME_MAX_LENGTH,
  ROLE_POLICY_MESSAGES,
  assertActorHolds,
  assertActiveChange,
  assertCopyableRole,
  assertCustomRoleId,
  assertNameIsNotSystemRole,
  assertRoleNotInUse,
  copyNameFor,
  grantablePart,
  normalizeRoleText,
  roleNameKey,
  toGrantablePermissions,
} from './role-policy';

/** The status and body a refusal answers with. */
function refusalOf(check: () => unknown): Record<string, unknown> {
  try {
    check();
  } catch (error) {
    if (error instanceof HttpException) return { status: error.getStatus(), ...(error.getResponse() as object) };
    throw error;
  }
  throw new Error('Expected a refusal');
}

describe('role policy', () => {
  describe('permission codes', () => {
    it('keeps known, grantable codes once each, in catalog order', () => {
      expect(toGrantablePermissions(['leases:view', 'bills:view', 'leases:view', 'residents:view'])).toEqual([
        'residents:view',
        'leases:view',
        'bills:view',
      ]);
      expect(toGrantablePermissions([])).toEqual([]);
    });

    it('refuses unknown codes and names them', () => {
      expect(refusalOf(() => toGrantablePermissions(['bills:view', 'bills:fly', 'superuser', 'ac:create']))).toEqual({
        status: 400,
        error: 'Bad Request',
        code: ROLE_ERROR_CODES.unknownPermission,
        message: ROLE_POLICY_MESSAGES.unknownPermission,
        details: { permissions: ['bills:fly', 'superuser', 'ac:create'] },
      });
    });

    it('refuses codes no custom role may hold, and names them', () => {
      expect(refusalOf(() => toGrantablePermissions(['roles:manage', 'bills:view', 'members:invite']))).toMatchObject({
        status: 400,
        code: ROLE_ERROR_CODES.notGrantable,
        details: { permissions: ['members:invite', 'roles:manage'] },
      });
    });

    it('checks unknown codes before grantability', () => {
      expect(refusalOf(() => toGrantablePermissions(['roles:manage', 'nope:nope']))).toMatchObject({
        code: ROLE_ERROR_CODES.unknownPermission,
      });
    });

    it("keeps only the grantable part of a system role's codes for a copy", () => {
      expect(grantablePart(permissionsOf('admin'))).toEqual(
        ALL_PERMISSIONS.filter(
          (code) => !['members:invite', 'members:update', 'members:deactivate', 'roles:manage'].includes(code),
        ),
      );
      expect(grantablePart(permissionsOf('member'))).toEqual(permissionsOf('member'));
    });
  });

  describe('no granting beyond what you hold', () => {
    it('lets owners and admins give any code', () => {
      for (const role of ['owner', 'admin']) {
        expect(() => assertActorHolds(permissionsOf(role), ALL_PERMISSIONS)).not.toThrow();
      }
    });

    it('refuses the codes the actor lacks, and names them', () => {
      const asked: Permission[] = ['bills:view', 'payments:void', 'payments:record'];

      expect(refusalOf(() => assertActorHolds(permissionsOf('member'), asked))).toMatchObject({
        status: 403,
        code: ROLE_ERROR_CODES.notHeld,
        details: { permissions: ['payments:record', 'payments:void'] },
      });
      expect(() => assertActorHolds(['bills:view'], ['bills:view'])).not.toThrow();
    });
  });

  describe('locked and app roles', () => {
    it.each(['owner', 'admin', 'member', 'resident', 'parking_attendant'])('locks the %s system role', (roleId) => {
      expect(refusalOf(() => assertCustomRoleId(roleId))).toMatchObject({ status: 403, code: ROLE_ERROR_CODES.locked });
    });

    it('leaves custom role ids alone', () => {
      expect(() => assertCustomRoleId('6f1c2a9e-4b7d-4c1e-9a3f-2d8b5e7c1a40')).not.toThrow();
    });

    it('copies staff roles only', () => {
      for (const roleId of ['resident', 'parking_attendant']) {
        expect(refusalOf(() => assertCopyableRole(roleId))).toMatchObject({ code: ROLE_ERROR_CODES.notCopyable });
      }
      for (const roleId of ['owner', 'admin', 'member', '6f1c2a9e-4b7d-4c1e-9a3f-2d8b5e7c1a40']) {
        expect(() => assertCopyableRole(roleId)).not.toThrow();
      }
    });
  });

  describe('deleting', () => {
    it('refuses while anyone holds the role, with the count', () => {
      expect(refusalOf(() => assertRoleNotInUse(3))).toMatchObject({
        status: 409,
        code: ROLE_ERROR_CODES.inUse,
        message: '3 people have this role. Give them another role before deleting it.',
        details: { memberCount: 3 },
      });
      expect(refusalOf(() => assertRoleNotInUse(1))).toMatchObject({
        message: '1 person has this role. Give them another role before deleting it.',
      });
      expect(() => assertRoleNotInUse(0)).not.toThrow();
    });
  });

  describe('active toggle', () => {
    it('refuses a toggle to the state the role is already in', () => {
      expect(refusalOf(() => assertActiveChange(true, true))).toMatchObject({ code: ROLE_ERROR_CODES.alreadyActive });
      expect(refusalOf(() => assertActiveChange(false, false))).toMatchObject({
        code: ROLE_ERROR_CODES.alreadyInactive,
      });
      expect(() => assertActiveChange(true, false)).not.toThrow();
    });
  });

  describe('names', () => {
    it('compares names trimmed, single-spaced and case-insensitively', () => {
      expect(normalizeRoleText('  Leasing \t  Agent \n')).toBe('Leasing Agent');
      expect(roleNameKey(' LEASING  agent')).toBe(roleNameKey('Leasing Agent'));
    });

    it("refuses a system role's id or label, whatever the case", () => {
      for (const name of ['Admin', 'OWNER', 'parking attendant', 'Parking_Attendant', 'resident']) {
        expect(refusalOf(() => assertNameIsNotSystemRole(roleNameKey(name)))).toMatchObject({
          status: 409,
          code: ROLE_ERROR_CODES.nameTaken,
        });
      }
      expect(() => assertNameIsNotSystemRole(roleNameKey('Admins'))).not.toThrow();
    });

    it('names a copy after its source, numbering it past taken names', () => {
      expect(copyNameFor('Leasing agent', new Set())).toBe('Leasing agent (copy)');
      expect(copyNameFor('Leasing agent', new Set(['leasing agent (copy)']))).toBe('Leasing agent (copy 2)');
      expect(copyNameFor('Leasing agent', new Set(['leasing agent (copy)', 'leasing agent (copy 2)']))).toBe(
        'Leasing agent (copy 3)',
      );
    });

    it('cuts a long source name so the copy name fits', () => {
      const name = copyNameFor('x'.repeat(ROLE_NAME_MAX_LENGTH), new Set());

      expect(name).toHaveLength(ROLE_NAME_MAX_LENGTH);
      expect(name.endsWith(' (copy)')).toBe(true);
    });
  });
});
