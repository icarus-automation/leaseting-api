import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { MemberStatus } from '@prisma/client';

import { Permission, permissionsOf } from '../../core/auth/permissions';
import { PropertyScope } from '../../core/auth/property-scope';
import { limitedTo } from '../../core/auth/property-scope.fixture';
import {
  MEMBER_POLICY_MESSAGES,
  PolicyMember,
  RoleGrant,
  assertCanAssignRole,
  assertCanChangeAttendantPropertyAccess,
  assertCanChangeMemberPropertyAccess,
  assertCanChangeRole,
  assertCanDeactivate,
  assertCanGiveProperties,
  assertCanInviteWithRole,
  assertCanReactivate,
  assertCanResetPassword,
  assertCanTransferOwnership,
  PASSWORD_RESET_MESSAGES,
} from './member-policy';
import { PROPERTY_ACCESS_ERROR_CODES, PROPERTY_ACCESS_MESSAGES } from './property-access';

let nextId = 0;
const member = (role: string, status: MemberStatus = MemberStatus.ACTIVE): PolicyMember => ({
  id: `member-${++nextId}`,
  role,
  status,
});

const owner = member('owner');
const secondOwner = member('owner');
const admin = member('admin');
const otherAdmin = member('admin');
const staff = member('member');
const resident = member('resident');
const attendant = member('parking_attendant');

const LEASING_AGENT_ID = '6f1c2a9e-4b7d-4c1e-9a3f-2d8b5e7c1a40';
const leasingAgent: RoleGrant = {
  id: LEASING_AGENT_ID,
  isActive: true,
  permissions: ['residents:view', 'leases:view', 'leases:manage'],
};
const agent = member(LEASING_AGENT_ID);

/** A system role grant, with the permissions the role really holds. */
const systemGrant = (role: string): RoleGrant => ({ id: role, isActive: true, permissions: permissionsOf(role) });

/** Replays a change by `actor`, who holds exactly their own role's permissions unless told otherwise. */
const changeRole = (
  actor: PolicyMember,
  target: PolicyMember,
  role: string | RoleGrant,
  activeOwnerCount: number,
  actorPermissions: readonly Permission[] = permissionsOf(actor.role),
) =>
  assertCanChangeRole(
    actor,
    target,
    typeof role === 'string' ? systemGrant(role) : role,
    activeOwnerCount,
    actorPermissions,
  );

describe('member policy', () => {
  describe('assigning a role', () => {
    it('refuses a role above your own', () => {
      expect(() => assertCanAssignRole(staff, 'admin')).toThrow(
        new ForbiddenException(MEMBER_POLICY_MESSAGES.roleAboveYourOwn),
      );
      expect(() => assertCanAssignRole(admin, 'owner')).toThrow(ForbiddenException);
    });

    it('allows your own role or one below it', () => {
      expect(() => assertCanAssignRole(admin, 'admin')).not.toThrow();
      expect(() => assertCanAssignRole(admin, 'member')).not.toThrow();
      expect(() => assertCanAssignRole(owner, 'admin')).not.toThrow();
    });
  });

  describe('changing a role', () => {
    it('refuses your own role', () => {
      expect(() => changeRole(owner, owner, 'admin', 2)).toThrow(
        new ForbiddenException(MEMBER_POLICY_MESSAGES.ownRole),
      );
      expect(() => changeRole(admin, admin, 'member', 1)).toThrow(ForbiddenException);
    });

    it('stops an admin from changing another admin or an owner', () => {
      expect(() => changeRole(admin, otherAdmin, 'member', 1)).toThrow(
        new ForbiddenException(MEMBER_POLICY_MESSAGES.ownerOrAdminTarget),
      );
      expect(() => changeRole(admin, owner, 'admin', 1)).toThrow(ForbiddenException);
    });

    it('lets the owner demote an admin, and an admin promote a member to admin', () => {
      expect(() => changeRole(owner, admin, 'member', 1)).not.toThrow();
      expect(() => changeRole(admin, staff, 'admin', 1)).not.toThrow();
    });

    it('refuses to demote an owner when no other active owner would remain', () => {
      // The count comes from the locked owner rows: here the target is the only active owner left.
      expect(() => changeRole(owner, secondOwner, 'admin', 1)).toThrow(
        new ConflictException(MEMBER_POLICY_MESSAGES.lastOwner),
      );
    });

    it('lets the owner change a deactivated owner without counting them', () => {
      expect(() => changeRole(owner, member('owner', MemberStatus.DEACTIVATED), 'admin', 1)).not.toThrow();
    });

    it('lets one owner demote another while an owner remains', () => {
      expect(() => changeRole(owner, secondOwner, 'admin', 2)).not.toThrow();
    });

    it('refuses a role above your own even on someone you outrank', () => {
      expect(() => changeRole(admin, staff, 'owner', 1)).toThrow(
        new ForbiddenException(MEMBER_POLICY_MESSAGES.roleAboveYourOwn),
      );
    });

    it('refuses a no-op change', () => {
      expect(() => changeRole(owner, staff, 'member', 1)).toThrow(
        new ConflictException(MEMBER_POLICY_MESSAGES.sameRole),
      );
    });

    it.each([resident, attendant])('leaves $role accounts to their own pages', (target) => {
      expect(() => changeRole(owner, target, 'member', 1)).toThrow(
        new BadRequestException(MEMBER_POLICY_MESSAGES.dedicatedAppTarget),
      );
    });

    describe('with a custom role', () => {
      it('lets an admin give an active custom role, and move its holder to another role', () => {
        expect(() => changeRole(admin, staff, leasingAgent, 1)).not.toThrow();
        expect(() => changeRole(admin, agent, 'member', 1)).not.toThrow();
        expect(() => changeRole(owner, agent, 'admin', 1)).not.toThrow();
      });

      it('refuses an inactive custom role, but not before the who-may-change-whom checks', () => {
        const inactive = { ...leasingAgent, isActive: false };

        expect(() => changeRole(admin, staff, inactive, 1)).toThrow(
          new ConflictException(MEMBER_POLICY_MESSAGES.inactiveRole),
        );
        expect(() => changeRole(admin, otherAdmin, inactive, 1)).toThrow(
          new ForbiddenException(MEMBER_POLICY_MESSAGES.ownerOrAdminTarget),
        );
      });

      it('refuses a custom role that grants a permission the actor lacks', () => {
        const withoutLeases = permissionsOf('admin').filter((permission) => permission !== 'leases:manage');

        expect(() => changeRole(admin, staff, leasingAgent, 1, withoutLeases)).toThrow(
          new ForbiddenException(MEMBER_POLICY_MESSAGES.roleAboveYourOwn),
        );
      });

      it('refuses giving someone the custom role they already hold', () => {
        expect(() => changeRole(admin, agent, leasingAgent, 1)).toThrow(
          new ConflictException(MEMBER_POLICY_MESSAGES.sameRole),
        );
      });
    });
  });

  describe('deactivating', () => {
    it('refuses yourself', () => {
      expect(() => assertCanDeactivate(admin, admin, 1)).toThrow(
        new ForbiddenException(MEMBER_POLICY_MESSAGES.ownDeactivation),
      );
      expect(() => assertCanDeactivate(owner, owner, 2)).toThrow(ForbiddenException);
    });

    it('stops an admin from deactivating another admin or an owner', () => {
      expect(() => assertCanDeactivate(admin, otherAdmin, 1)).toThrow(
        new ForbiddenException(MEMBER_POLICY_MESSAGES.ownerOrAdminTarget),
      );
      expect(() => assertCanDeactivate(admin, owner, 1)).toThrow(ForbiddenException);
    });

    it('lets an admin deactivate a member, and the owner deactivate an admin', () => {
      expect(() => assertCanDeactivate(admin, staff, 1)).not.toThrow();
      expect(() => assertCanDeactivate(owner, admin, 1)).not.toThrow();
    });

    it('refuses to deactivate an owner when no other active owner would remain', () => {
      expect(() => assertCanDeactivate(owner, secondOwner, 1)).toThrow(
        new ConflictException(MEMBER_POLICY_MESSAGES.lastOwner),
      );
    });

    it('lets one owner deactivate another while an owner remains', () => {
      expect(() => assertCanDeactivate(owner, secondOwner, 2)).not.toThrow();
    });

    it('refuses someone already deactivated', () => {
      expect(() => assertCanDeactivate(owner, member('member', MemberStatus.DEACTIVATED), 1)).toThrow(
        new ConflictException(MEMBER_POLICY_MESSAGES.alreadyDeactivated),
      );
    });

    it.each([resident, attendant])('leaves $role accounts to their own pages', (target) => {
      expect(() => assertCanDeactivate(owner, target, 1)).toThrow(BadRequestException);
    });
  });

  describe('reactivating', () => {
    const deactivatedAdmin = member('admin', MemberStatus.DEACTIVATED);
    const deactivatedStaff = member('member', MemberStatus.DEACTIVATED);

    it('stops an admin from reactivating another admin', () => {
      expect(() => assertCanReactivate(admin, deactivatedAdmin)).toThrow(
        new ForbiddenException(MEMBER_POLICY_MESSAGES.ownerOrAdminTarget),
      );
    });

    it('lets an admin reactivate a member, and the owner reactivate an admin', () => {
      expect(() => assertCanReactivate(admin, deactivatedStaff)).not.toThrow();
      expect(() => assertCanReactivate(owner, deactivatedAdmin)).not.toThrow();
    });

    it('refuses yourself, and someone who is not deactivated', () => {
      expect(() => assertCanReactivate(admin, admin)).toThrow(
        new ForbiddenException(MEMBER_POLICY_MESSAGES.ownReactivation),
      );
      expect(() => assertCanReactivate(owner, staff)).toThrow(
        new ConflictException(MEMBER_POLICY_MESSAGES.notDeactivated),
      );
    });
  });

  describe('inviting with a role', () => {
    it('gives an active custom role within your own permissions', () => {
      expect(() => assertCanInviteWithRole(admin, leasingAgent, permissionsOf('admin'))).not.toThrow();
    });

    it('refuses an inactive custom role', () => {
      expect(() =>
        assertCanInviteWithRole(admin, { ...leasingAgent, isActive: false }, permissionsOf('admin')),
      ).toThrow(new ConflictException(MEMBER_POLICY_MESSAGES.inactiveRole));
    });

    it('refuses a custom role with a permission you lack', () => {
      expect(() => assertCanInviteWithRole(staff, leasingAgent, ['residents:view'])).toThrow(
        new ForbiddenException(MEMBER_POLICY_MESSAGES.roleAboveYourOwn),
      );
    });
  });

  describe('property access', () => {
    const A = 'property-a';
    const B = 'property-b';
    const target = (role: string, propertyIds: string[] = []) => ({ ...member(role), propertyIds });

    const codeOf = (change: () => void): string | undefined => {
      try {
        change();
      } catch (error) {
        return ((error as ForbiddenException | BadRequestException).getResponse() as { code?: string }).code;
      }
      return undefined;
    };

    it('lets an owner or an unlimited admin limit a member or a custom role holder to any properties', () => {
      expect(() => assertCanChangeMemberPropertyAccess(owner, PropertyScope.ALL, target('member'), [A])).not.toThrow();
      expect(() =>
        assertCanChangeMemberPropertyAccess(admin, PropertyScope.ALL, target(LEASING_AGENT_ID, [A]), [A, B]),
      ).not.toThrow();
      expect(() => assertCanChangeMemberPropertyAccess(admin, PropertyScope.ALL, target('member', [A]), [])).not.toThrow();
    });

    it('never limits an owner', () => {
      const change = () => assertCanChangeMemberPropertyAccess(secondOwner, PropertyScope.ALL, target('owner'), [A]);

      expect(change).toThrow(BadRequestException);
      expect(codeOf(change)).toBe(PROPERTY_ACCESS_ERROR_CODES.ownerNotLimited);
    });

    it('refuses your own limits, and an admin limiting another admin', () => {
      expect(() =>
        assertCanChangeMemberPropertyAccess(admin, PropertyScope.ALL, { ...admin, propertyIds: [] }, [A]),
      ).toThrow(new ForbiddenException(MEMBER_POLICY_MESSAGES.ownPropertyAccess));
      expect(() => assertCanChangeMemberPropertyAccess(admin, PropertyScope.ALL, target('admin'), [A])).toThrow(
        new ForbiddenException(MEMBER_POLICY_MESSAGES.ownerOrAdminTarget),
      );
    });

    it('sends tenants and parking attendants to their own pages', () => {
      expect(() => assertCanChangeMemberPropertyAccess(owner, PropertyScope.ALL, target('resident'), [A])).toThrow(
        new BadRequestException(MEMBER_POLICY_MESSAGES.dedicatedAppTarget),
      );
    });

    it('keeps a limited admin within their own properties', () => {
      expect(() => assertCanChangeMemberPropertyAccess(admin, limitedTo(A, B), target('member', [A]), [B])).not.toThrow();
      expect(codeOf(() => assertCanChangeMemberPropertyAccess(admin, limitedTo(A), target('member', [A]), [A, B]))).toBe(
        PROPERTY_ACCESS_ERROR_CODES.notHeld,
      );
      // Every property is beyond anyone limited.
      expect(codeOf(() => assertCanChangeMemberPropertyAccess(admin, limitedTo(A), target('member', [A]), []))).toBe(
        PROPERTY_ACCESS_ERROR_CODES.notHeld,
      );
    });

    it('stops a limited admin from changing someone with access they lack', () => {
      const change = () => assertCanChangeMemberPropertyAccess(admin, limitedTo(A), target('member', [A, B]), [A]);

      expect(change).toThrow(new ForbiddenException(PROPERTY_ACCESS_MESSAGES.beyondYours));
      expect(codeOf(() => assertCanChangeMemberPropertyAccess(admin, limitedTo(A), target('member'), [A]))).toBe(
        PROPERTY_ACCESS_ERROR_CODES.notHeld,
      );
    });

    it('applies the same ceiling to parking attendants and to invitations', () => {
      expect(() => assertCanChangeAttendantPropertyAccess(limitedTo(A), { propertyIds: [A] }, [A])).not.toThrow();
      expect(codeOf(() => assertCanChangeAttendantPropertyAccess(limitedTo(A), { propertyIds: [] }, [A]))).toBe(
        PROPERTY_ACCESS_ERROR_CODES.notHeld,
      );
      expect(() => assertCanGiveProperties(limitedTo(A), [A])).not.toThrow();
      expect(codeOf(() => assertCanGiveProperties(limitedTo(A), [B]))).toBe(PROPERTY_ACCESS_ERROR_CODES.notHeld);
      expect(() => assertCanGiveProperties(PropertyScope.ALL, [])).not.toThrow();
    });
  });

  describe('transferring ownership', () => {
    it('is the owner alone', () => {
      expect(() => assertCanTransferOwnership(admin, staff)).toThrow(
        new ForbiddenException(MEMBER_POLICY_MESSAGES.transferNotOwner),
      );
      expect(() => assertCanTransferOwnership(owner, admin)).not.toThrow();
      expect(() => assertCanTransferOwnership(owner, staff)).not.toThrow();
    });

    it('refuses yourself, an existing owner, a deactivated member, and app accounts', () => {
      expect(() => assertCanTransferOwnership(owner, owner)).toThrow(
        new BadRequestException(MEMBER_POLICY_MESSAGES.transferToSelf),
      );
      expect(() => assertCanTransferOwnership(owner, secondOwner)).toThrow(
        new ConflictException(MEMBER_POLICY_MESSAGES.transferToOwner),
      );
      expect(() => assertCanTransferOwnership(owner, member('admin', MemberStatus.DEACTIVATED))).toThrow(
        new ConflictException(MEMBER_POLICY_MESSAGES.transferToDeactivated),
      );
      expect(() => assertCanTransferOwnership(owner, resident)).toThrow(BadRequestException);
    });
  });

  describe('assertCanResetPassword', () => {
    const custom = member(LEASING_AGENT_ID);

    it('lets an owner reset an admin, a member, a custom role, a resident, an attendant, and another owner', () => {
      for (const target of [admin, staff, custom, resident, attendant, secondOwner]) {
        expect(() => assertCanResetPassword(owner, target, 'ACTIVE')).not.toThrow();
      }
    });

    it('refuses a member role and a custom role', () => {
      expect(() => assertCanResetPassword(staff, resident, 'ACTIVE')).toThrow(
        new ForbiddenException(PASSWORD_RESET_MESSAGES.notOwnerOrAdmin),
      );
      expect(() => assertCanResetPassword(custom, staff, 'ACTIVE')).toThrow(ForbiddenException);
    });

    it('refuses a reset sent to yourself', () => {
      expect(() => assertCanResetPassword(owner, owner, 'ACTIVE')).toThrow(
        new ForbiddenException(PASSWORD_RESET_MESSAGES.self),
      );
      expect(() => assertCanResetPassword(admin, admin, 'ACTIVE')).toThrow(ForbiddenException);
    });

    it('refuses an admin resetting an owner or another admin', () => {
      expect(() => assertCanResetPassword(admin, owner, 'ACTIVE')).toThrow(
        new ForbiddenException(PASSWORD_RESET_MESSAGES.adminTarget),
      );
      expect(() => assertCanResetPassword(admin, otherAdmin, 'ACTIVE')).toThrow(ForbiddenException);
      expect(() => assertCanResetPassword(admin, staff, 'ACTIVE')).not.toThrow();
      expect(() => assertCanResetPassword(admin, resident, 'ACTIVE')).not.toThrow();
    });

    it('refuses an invited login with a conflict, and a deactivated one too', () => {
      expect(() => assertCanResetPassword(owner, resident, 'INVITED')).toThrow(
        new ConflictException(PASSWORD_RESET_MESSAGES.invited),
      );
      expect(() => assertCanResetPassword(owner, staff, 'DEACTIVATED')).toThrow(
        new ConflictException(PASSWORD_RESET_MESSAGES.notActive),
      );
    });
  });
});
