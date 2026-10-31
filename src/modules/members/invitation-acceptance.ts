import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { isSystemRole } from '../../core/auth/organization-roles';
import { lockCustomRole } from '../roles/role-records';

/**
 * Steps every accept path shares (the password accept page and Google
 * sign-in): the invited role must still be one that can be given, and the
 * invitation's property limits move onto the new membership. Both run inside
 * the accept's own transaction.
 */

export const INVITATION_ROLE_MESSAGES = {
  roleGone: 'The role on this invitation no longer exists. Ask the person who invited you for a new invitation.',
  roleInactive:
    'The role on this invitation is turned off. Ask the person who invited you to turn it back on, or to send a new invitation.',
} as const;

/**
 * 409 when the invitation names a custom role that was deleted or turned off
 * since it was sent. The role stays locked until commit, so it can't be
 * deleted or turned off while it is being given.
 */
export async function assertInvitedRoleUsable(
  tx: Prisma.TransactionClient,
  organizationId: string,
  role: string,
): Promise<void> {
  if (isSystemRole(role)) return;

  try {
    const custom = await lockCustomRole(tx, organizationId, role);
    if (!custom.isActive) throw new ConflictException(INVITATION_ROLE_MESSAGES.roleInactive);
  } catch (error) {
    if (error instanceof NotFoundException) throw new ConflictException(INVITATION_ROLE_MESSAGES.roleGone);
    throw error;
  }
}

/** Gives the new membership the invitation's property limits. Empty: every property, the default. */
export async function applyInvitedPropertyAccess(
  tx: Prisma.TransactionClient,
  memberId: string,
  propertyIds: readonly string[],
): Promise<void> {
  if (propertyIds.length === 0) return;
  await tx.member.update({ where: { id: memberId }, data: { propertyIds: [...propertyIds] } });
}
