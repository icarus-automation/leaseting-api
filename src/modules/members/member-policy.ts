import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { MemberStatus } from '@prisma/client';

import { isDedicatedAppRole } from '../../core/auth/organization-roles';

/**
 * Who may change whom in an organization. Every member and invitation change
 * passes through these checks before it is written; the services only fetch
 * the rows they need.
 */

/** Roles an invitation or a role change may give. Ownership moves only by transfer. */
export const ASSIGNABLE_ROLES = ['admin', 'member'] as const;

export type AssignableRole = (typeof ASSIGNABLE_ROLES)[number];

const OWNER = 'owner';
const ADMIN = 'admin';

const ROLE_RANK: Record<string, number> = { owner: 3, admin: 2, member: 1 };

export interface PolicyMember {
  id: string;
  role: string;
  status: MemberStatus;
}

export const MEMBER_POLICY_MESSAGES = {
  roleAboveYourOwn: "You can't give someone a role above your own.",
  ownRole: "You can't change your own role. Ask the owner or another admin.",
  ownDeactivation: "You can't deactivate yourself. Ask the owner or another admin.",
  ownReactivation: "You can't reactivate yourself. Ask the owner or another admin.",
  ownerOrAdminTarget: 'Only the owner can change, deactivate, or reactivate an admin or owner.',
  dedicatedAppTarget:
    'Tenants and parking attendants are managed from their tenant and parking attendant pages, not the team.',
  sameRole: 'This person already has that role.',
  lastOwner: 'The organization needs an owner. Transfer ownership to someone else first.',
  alreadyDeactivated: 'This person is already deactivated.',
  notDeactivated: 'This person is not deactivated.',
  transferNotOwner: 'Only the owner can transfer ownership.',
  transferToSelf: 'You already own this organization.',
  transferToOwner: 'This person is already an owner.',
  transferToDeactivated: 'Reactivate this person before making them the owner.',
} as const;

const rankOf = (role: string) => ROLE_RANK[role] ?? 0;

const isOwnerOrAdmin = (role: string) => role === OWNER || role === ADMIN;

/** Inviting assigns the invited role, so it follows the same ceiling as a role change. */
export function assertCanAssignRole(actor: PolicyMember, role: string): void {
  if (rankOf(role) > rankOf(actor.role)) throw new ForbiddenException(MEMBER_POLICY_MESSAGES.roleAboveYourOwn);
}

function assertStaffTarget(target: PolicyMember): void {
  if (isDedicatedAppRole(target.role)) throw new BadRequestException(MEMBER_POLICY_MESSAGES.dedicatedAppTarget);
}

/** Admins act on members only. Owners act on anyone, including other owners. */
function assertOutranksTarget(actor: PolicyMember, target: PolicyMember): void {
  if (isOwnerOrAdmin(target.role) && actor.role !== OWNER) {
    throw new ForbiddenException(MEMBER_POLICY_MESSAGES.ownerOrAdminTarget);
  }
}

/**
 * An active owner may only lose that role or be turned off while another
 * active owner remains. `activeOwnerCount` includes the target.
 */
function assertAnotherOwnerRemains(target: PolicyMember, activeOwnerCount: number): void {
  const isActiveOwner = target.role === OWNER && target.status === MemberStatus.ACTIVE;
  if (isActiveOwner && activeOwnerCount <= 1) throw new ConflictException(MEMBER_POLICY_MESSAGES.lastOwner);
}

export function assertCanChangeRole(
  actor: PolicyMember,
  target: PolicyMember,
  role: AssignableRole,
  activeOwnerCount: number,
): void {
  if (actor.id === target.id) throw new ForbiddenException(MEMBER_POLICY_MESSAGES.ownRole);
  assertStaffTarget(target);
  assertOutranksTarget(actor, target);
  assertCanAssignRole(actor, role);
  if (target.role === role) throw new ConflictException(MEMBER_POLICY_MESSAGES.sameRole);
  assertAnotherOwnerRemains(target, activeOwnerCount);
}

export function assertCanDeactivate(actor: PolicyMember, target: PolicyMember, activeOwnerCount: number): void {
  if (actor.id === target.id) throw new ForbiddenException(MEMBER_POLICY_MESSAGES.ownDeactivation);
  assertStaffTarget(target);
  assertOutranksTarget(actor, target);
  if (target.status === MemberStatus.DEACTIVATED) {
    throw new ConflictException(MEMBER_POLICY_MESSAGES.alreadyDeactivated);
  }
  assertAnotherOwnerRemains(target, activeOwnerCount);
}

export function assertCanReactivate(actor: PolicyMember, target: PolicyMember): void {
  if (actor.id === target.id) throw new ForbiddenException(MEMBER_POLICY_MESSAGES.ownReactivation);
  assertStaffTarget(target);
  assertOutranksTarget(actor, target);
  if (target.status !== MemberStatus.DEACTIVATED) throw new ConflictException(MEMBER_POLICY_MESSAGES.notDeactivated);
}

export function assertCanTransferOwnership(actor: PolicyMember, target: PolicyMember): void {
  if (actor.role !== OWNER) throw new ForbiddenException(MEMBER_POLICY_MESSAGES.transferNotOwner);
  if (actor.id === target.id) throw new BadRequestException(MEMBER_POLICY_MESSAGES.transferToSelf);
  assertStaffTarget(target);
  if (target.role === OWNER) throw new ConflictException(MEMBER_POLICY_MESSAGES.transferToOwner);
  if (target.status === MemberStatus.DEACTIVATED) {
    throw new ConflictException(MEMBER_POLICY_MESSAGES.transferToDeactivated);
  }
}
