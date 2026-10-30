import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { MemberStatus } from '@prisma/client';

import {
  MEMBER_POLICY_MESSAGES,
  PolicyMember,
  assertCanAssignRole,
  assertCanChangeRole,
  assertCanDeactivate,
  assertCanReactivate,
  assertCanTransferOwnership,
} from './member-policy';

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
const tenant = member('tenant');
const attendant = member('parking_attendant');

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
      expect(() => assertCanChangeRole(owner, owner, 'admin', 2)).toThrow(
        new ForbiddenException(MEMBER_POLICY_MESSAGES.ownRole),
      );
      expect(() => assertCanChangeRole(admin, admin, 'member', 1)).toThrow(ForbiddenException);
    });

    it('stops an admin from changing another admin or an owner', () => {
      expect(() => assertCanChangeRole(admin, otherAdmin, 'member', 1)).toThrow(
        new ForbiddenException(MEMBER_POLICY_MESSAGES.ownerOrAdminTarget),
      );
      expect(() => assertCanChangeRole(admin, owner, 'admin', 1)).toThrow(ForbiddenException);
    });

    it('lets the owner demote an admin, and an admin promote a member to admin', () => {
      expect(() => assertCanChangeRole(owner, admin, 'member', 1)).not.toThrow();
      expect(() => assertCanChangeRole(admin, staff, 'admin', 1)).not.toThrow();
    });

    it('refuses to demote an owner when no other active owner would remain', () => {
      // The count comes from the locked owner rows: here the target is the only active owner left.
      expect(() => assertCanChangeRole(owner, secondOwner, 'admin', 1)).toThrow(
        new ConflictException(MEMBER_POLICY_MESSAGES.lastOwner),
      );
    });

    it('lets the owner change a deactivated owner without counting them', () => {
      expect(() => assertCanChangeRole(owner, member('owner', MemberStatus.DEACTIVATED), 'admin', 1)).not.toThrow();
    });

    it('lets one owner demote another while an owner remains', () => {
      expect(() => assertCanChangeRole(owner, secondOwner, 'admin', 2)).not.toThrow();
    });

    it('refuses a role above your own even on someone you outrank', () => {
      expect(() => assertCanChangeRole(admin, staff, 'owner' as never, 1)).toThrow(
        new ForbiddenException(MEMBER_POLICY_MESSAGES.roleAboveYourOwn),
      );
    });

    it('refuses a no-op change', () => {
      expect(() => assertCanChangeRole(owner, staff, 'member', 1)).toThrow(
        new ConflictException(MEMBER_POLICY_MESSAGES.sameRole),
      );
    });

    it.each([tenant, attendant])('leaves $role accounts to their own pages', (target) => {
      expect(() => assertCanChangeRole(owner, target, 'member', 1)).toThrow(
        new BadRequestException(MEMBER_POLICY_MESSAGES.dedicatedAppTarget),
      );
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

    it.each([tenant, attendant])('leaves $role accounts to their own pages', (target) => {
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
      expect(() => assertCanTransferOwnership(owner, tenant)).toThrow(BadRequestException);
    });
  });
});
