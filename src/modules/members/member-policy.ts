import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { MemberStatus } from '@prisma/client';

import { isDedicatedAppRole } from '../../core/auth/organization-roles';
import { roleNamesOf } from '../../core/auth/permissions';
import type { Permission } from '../../core/auth/permissions';
import type { PropertyScope } from '../../core/auth/property-scope';
import { PROPERTY_ACCESS_ERROR_CODES, PROPERTY_ACCESS_MESSAGES } from './property-access';

/**
 * Who may change whom in an organization. Every member and invitation change
 * passes through these checks before it is written; the services only fetch
 * the rows they need.
 */

/**
 * System roles an invitation or a role change may give. Ownership moves only
 * by transfer. Both may also give an active custom role.
 */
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

/** The role a change would give: a system role, or a custom role by its id. */
export interface RoleGrant {
  id: string;
  isActive: boolean;
  permissions: readonly Permission[];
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
  inactiveRole: 'This role is inactive. Turn it back on before giving it to anyone.',
  lastOwner: 'The organization needs an owner. Transfer ownership to someone else first.',
  alreadyDeactivated: 'This person is already deactivated.',
  notDeactivated: 'This person is not deactivated.',
  transferNotOwner: 'Only the owner can transfer ownership.',
  transferToSelf: 'You already own this organization.',
  transferToOwner: 'This person is already an owner.',
  transferToDeactivated: 'Reactivate this person before making them the owner.',
  ownPropertyAccess: "You can't change your own property access. Ask the owner or another admin.",
} as const;

export const PASSWORD_RESET_MESSAGES = {
  notOwnerOrAdmin: 'Only an owner or an admin can send a password reset.',
  self: "You can't reset your own password from here.",
  adminTarget: "An admin can't reset an owner's or another admin's password.",
  invited: 'This person has not set a password yet. Resend their invite.',
  notActive: 'This person cannot receive a password reset.',
} as const;

/** Whether the person can sign in with the password they chose. */
export type PasswordResetAccess = 'ACTIVE' | 'INVITED' | 'DEACTIVATED';

/**
 * Who may email a password reset. Owner and admin only. A member cannot.
 * Nobody sends one to themselves. An admin cannot reset an owner or another
 * admin. An owner can reset every other active login, including another owner.
 * An invited person gets a 409 that says to resend the invite.
 */
export function assertCanResetPassword(
  actor: PolicyMember,
  target: PolicyMember,
  access: PasswordResetAccess,
): void {
  if (actor.role !== OWNER && actor.role !== ADMIN) {
    throw new ForbiddenException(PASSWORD_RESET_MESSAGES.notOwnerOrAdmin);
  }
  if (actor.id === target.id) throw new ForbiddenException(PASSWORD_RESET_MESSAGES.self);
  if (actor.role === ADMIN && (target.role === OWNER || target.role === ADMIN)) {
    throw new ForbiddenException(PASSWORD_RESET_MESSAGES.adminTarget);
  }
  if (access === 'INVITED') throw new ConflictException(PASSWORD_RESET_MESSAGES.invited);
  if (access !== 'ACTIVE') throw new ConflictException(PASSWORD_RESET_MESSAGES.notActive);
}

/** A member whose property limits a change would replace. */
export interface PropertyAccessTarget extends PolicyMember {
  /** The limits that apply now; empty for every property. */
  propertyIds: readonly string[];
}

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

/**
 * A role above your own outranks yours or grants a permission you lack, so a
 * custom role is weighed by its permissions. `actorPermissions` are the
 * actor's own in this organization.
 */
function assertCanGive(actor: PolicyMember, role: RoleGrant, actorPermissions: readonly Permission[]): void {
  assertCanAssignRole(actor, role.id);
  if (role.permissions.some((permission) => !actorPermissions.includes(permission))) {
    throw new ForbiddenException(MEMBER_POLICY_MESSAGES.roleAboveYourOwn);
  }
}

/**
 * An invitation gives its role on accept, so it follows the role change's
 * ceiling, and an inactive custom role can't go out on a new one.
 */
export function assertCanInviteWithRole(
  actor: PolicyMember,
  role: RoleGrant,
  actorPermissions: readonly Permission[],
): void {
  assertCanGive(actor, role, actorPermissions);
  if (!role.isActive) throw new ConflictException(MEMBER_POLICY_MESSAGES.inactiveRole);
}

/**
 * Property access follows the same ceiling as a role: you can only give
 * properties you reach yourself, and "every property" only if you have every
 * property. `requested` empty means every property.
 */
export function assertCanGiveProperties(actorScope: PropertyScope, requested: readonly string[]): void {
  if (actorScope.covers(requested)) return;
  throw new ForbiddenException({
    error: 'Forbidden',
    code: PROPERTY_ACCESS_ERROR_CODES.notHeld,
    message: PROPERTY_ACCESS_MESSAGES.notHeld,
    details: { propertyIds: requested.filter((propertyId) => !actorScope.includes(propertyId)) },
  });
}

/**
 * Replacing someone's limits needs their current access within yours too,
 * so a limited admin never drops properties they can't see.
 */
function assertCanReplaceProperties(
  actorScope: PropertyScope,
  current: readonly string[],
  requested: readonly string[],
): void {
  if (!actorScope.covers(current)) {
    throw new ForbiddenException({
      error: 'Forbidden',
      code: PROPERTY_ACCESS_ERROR_CODES.notHeld,
      message: PROPERTY_ACCESS_MESSAGES.beyondYours,
    });
  }
  assertCanGiveProperties(actorScope, requested);
}

/** A staff member's limits: the role change's rules, and owners are never limited. */
export function assertCanChangeMemberPropertyAccess(
  actor: PolicyMember,
  actorScope: PropertyScope,
  target: PropertyAccessTarget,
  requested: readonly string[],
): void {
  if (actor.id === target.id) throw new ForbiddenException(MEMBER_POLICY_MESSAGES.ownPropertyAccess);
  assertStaffTarget(target);
  if (roleNamesOf(target.role).includes(OWNER)) {
    throw new BadRequestException({
      error: 'Bad Request',
      code: PROPERTY_ACCESS_ERROR_CODES.ownerNotLimited,
      message: PROPERTY_ACCESS_MESSAGES.ownerNotLimited,
    });
  }
  assertOutranksTarget(actor, target);
  assertCanReplaceProperties(actorScope, target.propertyIds, requested);
}

/** A parking attendant's limits: anyone who manages attendants, within their own properties. */
export function assertCanChangeAttendantPropertyAccess(
  actorScope: PropertyScope,
  target: Pick<PropertyAccessTarget, 'propertyIds'>,
  requested: readonly string[],
): void {
  assertCanReplaceProperties(actorScope, target.propertyIds, requested);
}

export function assertCanChangeRole(
  actor: PolicyMember,
  target: PolicyMember,
  role: RoleGrant,
  activeOwnerCount: number,
  actorPermissions: readonly Permission[],
): void {
  if (actor.id === target.id) throw new ForbiddenException(MEMBER_POLICY_MESSAGES.ownRole);
  assertStaffTarget(target);
  assertOutranksTarget(actor, target);
  assertCanGive(actor, role, actorPermissions);
  if (target.role === role.id) throw new ConflictException(MEMBER_POLICY_MESSAGES.sameRole);
  // Members who already hold an inactive role keep it; nobody new gets it.
  if (!role.isActive) throw new ConflictException(MEMBER_POLICY_MESSAGES.inactiveRole);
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
