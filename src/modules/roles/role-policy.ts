import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';

import { ORGANIZATION_MEMBER_ROLES, isDedicatedAppRole, isSystemRole } from '../../core/auth/organization-roles';
import { ALL_PERMISSIONS, PERMISSION_METADATA, Permission, ROLE_METADATA, isPermission } from '../../core/auth/permissions';

/**
 * What a custom role may hold and who may shape it. Every role change passes
 * through these checks before it is written; RolesService only fetches and
 * locks the rows they need.
 */

export const ROLE_NAME_MIN_LENGTH = 2;
export const ROLE_NAME_MAX_LENGTH = 50;
export const ROLE_DESCRIPTION_MAX_LENGTH = 200;

// "Name (copy 99)" is as far as an automatic copy name goes.
const MAX_COPY_NUMBER = 99;

export const ROLE_ERROR_CODES = {
  locked: 'ROLE_LOCKED',
  notFound: 'ROLE_NOT_FOUND',
  nameTaken: 'ROLE_NAME_TAKEN',
  inUse: 'ROLE_IN_USE',
  alreadyActive: 'ROLE_ALREADY_ACTIVE',
  alreadyInactive: 'ROLE_ALREADY_INACTIVE',
  notCopyable: 'ROLE_NOT_COPYABLE',
  nothingToUpdate: 'ROLE_UPDATE_EMPTY',
  unknownPermission: 'UNKNOWN_PERMISSION',
  notGrantable: 'PERMISSION_NOT_GRANTABLE',
  notHeld: 'PERMISSION_NOT_HELD',
} as const;

type RoleErrorCode = (typeof ROLE_ERROR_CODES)[keyof typeof ROLE_ERROR_CODES];

export const ROLE_POLICY_MESSAGES = {
  locked: 'System roles are locked. Duplicate one to make a custom role you can change.',
  notFound: 'Role not found',
  nameTaken: 'Another role in this organization already has this name.',
  systemName: 'That name belongs to a system role. Choose another.',
  copyName: 'Every automatic name for this copy is taken. Choose a name for it.',
  inUse: (memberCount: number) =>
    `${memberCount} ${memberCount === 1 ? 'person has' : 'people have'} this role. Give them another role before deleting it.`,
  alreadyActive: 'This role is already active.',
  alreadyInactive: 'This role is already inactive.',
  notCopyable: "Tenant and parking attendant roles belong to their own apps, so they can't be copied.",
  nothingToUpdate: 'Send a name, a description, or permissions to change.',
  unknownPermission: 'Some of these permissions do not exist. Reload the permission list and try again.',
  notGrantable: "Some of these permissions can't be given to a custom role. They stay with owners and admins.",
  notHeld: "You can't give a role permissions you don't have yourself.",
  roleAboveYourOwn: "You can't change a role that has permissions you don't have yourself.",
} as const;

type RefusalDetails = Record<string, unknown>;

// The `error` names match what Nest writes for a plain message, so these
// bodies differ from the rest only by `code` and `details`.
const refusal = (error: string, code: RoleErrorCode, message: string, details?: RefusalDetails) => ({
  error,
  code,
  message,
  ...(details && { details }),
});

const badRequest = (code: RoleErrorCode, message: string, details?: RefusalDetails) =>
  new BadRequestException(refusal('Bad Request', code, message, details));

const forbidden = (code: RoleErrorCode, message: string, details?: RefusalDetails) =>
  new ForbiddenException(refusal('Forbidden', code, message, details));

const conflict = (code: RoleErrorCode, message: string, details?: RefusalDetails) =>
  new ConflictException(refusal('Conflict', code, message, details));

export const roleNotFound = (): NotFoundException =>
  new NotFoundException(refusal('Not Found', ROLE_ERROR_CODES.notFound, ROLE_POLICY_MESSAGES.notFound));

export const roleNameTaken = (): ConflictException =>
  conflict(ROLE_ERROR_CODES.nameTaken, ROLE_POLICY_MESSAGES.nameTaken);

export const nothingToUpdate = (): BadRequestException =>
  badRequest(ROLE_ERROR_CODES.nothingToUpdate, ROLE_POLICY_MESSAGES.nothingToUpdate);

/** Trims, single-spaces and NFC-normalizes the text a role is named or described with. */
export function normalizeRoleText(value: string): string {
  return value.normalize('NFC').replace(/\s+/g, ' ').trim();
}

/** The form role names are compared in: unique per organization, whatever the case. */
export function roleNameKey(name: string): string {
  return normalizeRoleText(name).toLowerCase();
}

// Both the id and the label, so neither "admin" nor "Parking attendant" can
// be taken by a custom role and sit next to the system role it imitates.
const SYSTEM_ROLE_NAME_KEYS = new Set(
  ORGANIZATION_MEMBER_ROLES.flatMap((id) => [roleNameKey(id), roleNameKey(ROLE_METADATA[id].label)]),
);

export function assertNameIsNotSystemRole(nameKey: string): void {
  if (SYSTEM_ROLE_NAME_KEYS.has(nameKey)) throw conflict(ROLE_ERROR_CODES.nameTaken, ROLE_POLICY_MESSAGES.systemName);
}

/** System roles are locked: no edit, no toggle, no delete. */
export function assertCustomRoleId(roleId: string): void {
  if (isSystemRole(roleId)) throw forbidden(ROLE_ERROR_CODES.locked, ROLE_POLICY_MESSAGES.locked);
}

/** A copy is a staff role, so a copy of an app-only role would hold nothing. */
export function assertCopyableRole(roleId: string): void {
  if (isDedicatedAppRole(roleId)) throw badRequest(ROLE_ERROR_CODES.notCopyable, ROLE_POLICY_MESSAGES.notCopyable);
}

/**
 * The codes a custom role is asked to hold, deduplicated and in catalog
 * order. Refuses unknown codes first, then codes no custom role may hold,
 * listing the offending codes in `details.permissions`.
 */
export function toGrantablePermissions(codes: readonly string[]): Permission[] {
  const requested = new Set(codes);
  const unknown = [...requested].filter((code) => !isPermission(code));
  if (unknown.length) {
    throw badRequest(ROLE_ERROR_CODES.unknownPermission, ROLE_POLICY_MESSAGES.unknownPermission, {
      permissions: unknown,
    });
  }

  const notGrantable = ALL_PERMISSIONS.filter((code) => requested.has(code) && !PERMISSION_METADATA[code].grantable);
  if (notGrantable.length) {
    throw badRequest(ROLE_ERROR_CODES.notGrantable, ROLE_POLICY_MESSAGES.notGrantable, { permissions: notGrantable });
  }

  return ALL_PERMISSIONS.filter((code) => requested.has(code));
}

/** The codes of a role a copy may keep: a copy of owner or admin leaves team management behind. */
export function grantablePart(permissions: readonly Permission[]): Permission[] {
  return permissions.filter((code) => PERMISSION_METADATA[code].grantable);
}

/**
 * No granting beyond what you hold: refuses when `permissions` includes a code
 * the actor lacks, listing those codes. Owners and admins hold every code.
 */
export function assertActorHolds(
  actorPermissions: readonly Permission[],
  permissions: readonly Permission[],
  message: string = ROLE_POLICY_MESSAGES.notHeld,
): void {
  const missing = ALL_PERMISSIONS.filter((code) => permissions.includes(code) && !actorPermissions.includes(code));
  if (missing.length) throw forbidden(ROLE_ERROR_CODES.notHeld, message, { permissions: missing });
}

/** `memberCount` counts everyone who holds the role, deactivated people included. */
export function assertRoleNotInUse(memberCount: number): void {
  if (memberCount > 0) {
    throw conflict(ROLE_ERROR_CODES.inUse, ROLE_POLICY_MESSAGES.inUse(memberCount), { memberCount });
  }
}

export function assertActiveChange(isActive: boolean, requested: boolean): void {
  if (isActive !== requested) return;
  throw requested
    ? conflict(ROLE_ERROR_CODES.alreadyActive, ROLE_POLICY_MESSAGES.alreadyActive)
    : conflict(ROLE_ERROR_CODES.alreadyInactive, ROLE_POLICY_MESSAGES.alreadyInactive);
}

/**
 * The first free automatic name for a copy: "Name (copy)", then
 * "Name (copy 2)" and on, with the source name cut to fit.
 */
export function copyNameFor(sourceName: string, takenNameKeys: ReadonlySet<string>): string {
  for (let copy = 1; copy <= MAX_COPY_NUMBER; copy += 1) {
    const suffix = copy === 1 ? ' (copy)' : ` (copy ${copy})`;
    const name = `${sourceName.slice(0, ROLE_NAME_MAX_LENGTH - suffix.length).trimEnd()}${suffix}`;
    const nameKey = roleNameKey(name);
    if (!SYSTEM_ROLE_NAME_KEYS.has(nameKey) && !takenNameKeys.has(nameKey)) return name;
  }
  throw conflict(ROLE_ERROR_CODES.nameTaken, ROLE_POLICY_MESSAGES.copyName);
}
