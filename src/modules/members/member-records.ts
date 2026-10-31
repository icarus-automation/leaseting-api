import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { MemberStatus, Prisma, TenantAccountStatus } from '@prisma/client';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import {
  Audience,
  PARKING_ATTENDANT_ROLE,
  TENANT_ROLE,
  audienceOf,
  isDedicatedAppRole,
} from '../../core/auth/organization-roles';
import type { AuditActor } from '../audit-events/audit-events.service';

export const MEMBER_SELECT = {
  id: true,
  role: true,
  status: true,
  deactivatedAt: true,
  createdAt: true,
  user: {
    select: {
      id: true,
      name: true,
      email: true,
      image: true,
      banned: true,
      tenantAccount: { select: { status: true } },
    },
  },
} satisfies Prisma.MemberSelect;

export type MemberRecord = Prisma.MemberGetPayload<{ select: typeof MEMBER_SELECT }>;

export type MemberAccessStatus = 'ACTIVE' | 'DEACTIVATED';

export interface MemberResponse {
  /** Membership id: the one the member routes take. */
  id: string;
  userId: string;
  name: string;
  email: string;
  image: string | null;
  /** A system role's name, or a custom role's id. */
  role: string;
  /** The role's label or custom name. Null only if the role no longer exists. */
  roleName: string | null;
  audience: Audience;
  status: MemberAccessStatus;
  deactivatedAt: Date | null;
  joinedAt: Date;
}

/**
 * Whether the person can get in. Staff follow their membership here; tenants
 * and parking attendants follow the switch on their own page.
 */
export function accessStatusOf(member: MemberRecord): MemberAccessStatus {
  const isOff =
    member.status === MemberStatus.DEACTIVATED ||
    (member.role === TENANT_ROLE && member.user.tenantAccount?.status === TenantAccountStatus.DISABLED) ||
    (member.role === PARKING_ATTENDANT_ROLE && Boolean(member.user.banned));
  return isOff ? 'DEACTIVATED' : 'ACTIVE';
}

export function toMemberResponse(member: MemberRecord, roleName: string | null): MemberResponse {
  return {
    id: member.id,
    userId: member.user.id,
    name: member.user.name,
    email: member.user.email,
    image: member.user.image,
    role: member.role,
    roleName,
    audience: audienceOf(member.role),
    status: accessStatusOf(member),
    deactivatedAt: member.deactivatedAt,
    joinedAt: member.createdAt,
  };
}

export function toAuditActor(session: UserSession): AuditActor {
  const user = session.user as { id: string; name: string; email: string };
  return { id: user.id, name: user.name, email: user.email };
}

/** The caller's own membership. The permission guard has already seen it active. */
export async function findActorMember(
  tx: Prisma.TransactionClient,
  organizationId: string,
  userId: string,
): Promise<MemberRecord> {
  const actor = await tx.member.findFirst({
    where: { organizationId, userId, status: MemberStatus.ACTIVE },
    select: MEMBER_SELECT,
  });
  if (!actor) throw new ForbiddenException('Insufficient permissions');
  return actor;
}

export async function findMember(
  tx: Prisma.TransactionClient,
  organizationId: string,
  memberId: string,
): Promise<MemberRecord> {
  const member = await tx.member.findFirst({ where: { id: memberId, organizationId }, select: MEMBER_SELECT });
  if (!member) throw new NotFoundException('Member not found');
  return member;
}

/**
 * Counts the active owners and locks their rows until commit, so two changes
 * that each leave one owner cannot both pass and leave none.
 */
export async function lockActiveOwners(tx: Prisma.TransactionClient, organizationId: string): Promise<number> {
  const owners = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "members"
    WHERE "organization_id" = ${organizationId} AND "role" = 'owner' AND "status" = 'ACTIVE'
    FOR UPDATE
  `;
  return owners.length;
}

export const STAFF_EMAIL_MESSAGES = {
  dedicatedAppAccount:
    "This email belongs to a Residence Care or parking terminal account, so it can't be used for a staff login. Invite them with a different email.",
  tenantRecord:
    "This email belongs to a tenant in this organization, so it can't be used for a staff login. Invite them with a different email.",
  alreadyMember: 'This person is already on the team.',
  deactivatedMember: 'This person is already on the team but deactivated. Reactivate them instead.',
} as const;

/**
 * Staff and app accounts never share an email: a tenant or parking attendant
 * account belongs to exactly one organization and its own app, and a tenant
 * record here would collide with their Residence Care login later.
 */
export async function assertEmailCanJoinAsStaff(
  tx: Prisma.TransactionClient,
  organizationId: string,
  email: string,
): Promise<void> {
  const user = await tx.user.findUnique({
    where: { email },
    select: { members: { select: { organizationId: true, role: true, status: true } } },
  });
  const memberships = user?.members ?? [];
  if (memberships.some((membership) => isDedicatedAppRole(membership.role))) {
    throw new ConflictException(STAFF_EMAIL_MESSAGES.dedicatedAppAccount);
  }

  const membershipHere = memberships.find((membership) => membership.organizationId === organizationId);
  if (membershipHere) {
    throw new ConflictException(
      membershipHere.status === MemberStatus.DEACTIVATED
        ? STAFF_EMAIL_MESSAGES.deactivatedMember
        : STAFF_EMAIL_MESSAGES.alreadyMember,
    );
  }

  const tenant = await tx.tenant.findFirst({
    where: { organizationId, email: { equals: email, mode: 'insensitive' } },
    select: { id: true },
  });
  if (tenant) throw new ConflictException(STAFF_EMAIL_MESSAGES.tenantRecord);
}
