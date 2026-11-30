import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { AuditTargetType, MemberStatus, Prisma, ResidentAccountStatus } from '@prisma/client';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import {
  Audience,
  PARKING_ATTENDANT_ROLE,
  RESIDENT_ROLE,
  audienceOf,
  isDedicatedAppRole,
} from '../../core/auth/organization-roles';
import { Permission, grantedPermissionsOf } from '../../core/auth/permissions';
import type { AuditActor } from '../audit-events/audit-events.service';
import { PropertyAccessResponse, PropertyRef, effectivePropertyIds, toPropertyAccess } from './property-access';

export const MEMBER_SELECT = {
  id: true,
  role: true,
  status: true,
  deactivatedAt: true,
  propertyIds: true,
  grantedPermissions: true,
  lastActiveAt: true,
  createdAt: true,
  user: {
    select: {
      id: true,
      name: true,
      email: true,
      image: true,
      banned: true,
      residentAccount: { select: { status: true } },
      accounts: {
        where: { providerId: 'credential' },
        select: { password: true },
        take: 1,
      },
    },
  },
} satisfies Prisma.MemberSelect;

export type MemberRecord = Prisma.MemberGetPayload<{ select: typeof MEMBER_SELECT }>;

export type MemberAccessStatus = 'ACTIVE' | 'DEACTIVATED' | 'INVITED';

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
  /** Staff and parking attendants. Owners and residents are never limited. */
  propertyAccess: PropertyAccessResponse;
  /** Codes given to a parking attendant's account. Empty for everyone else, whose role decides. */
  grantedPermissions: Permission[];
  /** Their most recent activity in this organization; null if they never signed in. */
  lastActiveAt: Date | null;
}

/** What a member response needs beyond the row: names and sessions, loaded per page. */
export interface MemberPresentation {
  roleName: string | null;
  propertyRefs: ReadonlyMap<string, PropertyRef>;
  /** The newest session activity in this organization, if any. */
  lastSessionAt: Date | null;
}

/**
 * A credential row with a null password has not chosen one yet. A Google-only
 * user has no such row and stays active. The hash never leaves this function.
 */
export function credentialPasswordMissing(member: MemberRecord): boolean {
  const credential = member.user.accounts?.[0];
  return credential !== undefined && credential.password === null;
}

/**
 * Whether the person can get in. Staff follow their membership here; residents
 * and parking attendants follow the switch on their own page. Deactivated
 * wins over an invite that was never accepted.
 */
export function accessStatusOf(member: MemberRecord): MemberAccessStatus {
  const isOff =
    member.status === MemberStatus.DEACTIVATED ||
    (member.role === RESIDENT_ROLE && member.user.residentAccount?.status === ResidentAccountStatus.DISABLED) ||
    (member.role === PARKING_ATTENDANT_ROLE && Boolean(member.user.banned));
  if (isOff) return 'DEACTIVATED';
  if (credentialPasswordMissing(member)) return 'INVITED';
  return 'ACTIVE';
}

export function toMemberResponse(member: MemberRecord, presentation: MemberPresentation): MemberResponse {
  return {
    id: member.id,
    userId: member.user.id,
    name: member.user.name,
    email: member.user.email,
    image: member.user.image,
    role: member.role,
    roleName: presentation.roleName,
    audience: audienceOf(member.role),
    status: accessStatusOf(member),
    deactivatedAt: member.deactivatedAt,
    joinedAt: member.createdAt,
    propertyAccess: toPropertyAccess(effectivePropertyIds(member.role, member.propertyIds), presentation.propertyRefs),
    grantedPermissions: grantedPermissionsOf(member.role, member.grantedPermissions),
    lastActiveAt: latestOf(member.lastActiveAt, presentation.lastSessionAt),
  };
}

function latestOf(...dates: (Date | null)[]): Date | null {
  return dates.reduce<Date | null>((latest, date) => (date && (!latest || date > latest) ? date : latest), null);
}

/**
 * The newest session activity per user in this organization. Sessions stop
 * at sign-out, so `Member.lastActiveAt` carries activity past them; together
 * they cover people who signed in before activity was recorded.
 */
export async function findLastSessionActivity(
  db: Pick<Prisma.TransactionClient, 'session'>,
  organizationId: string,
  userIds: readonly string[],
): Promise<Map<string, Date>> {
  if (userIds.length === 0) return new Map();
  const groups = await db.session.groupBy({
    by: ['userId'],
    where: { userId: { in: [...new Set(userIds)] }, activeOrganizationId: organizationId },
    _max: { updatedAt: true },
  });
  return new Map(groups.flatMap((group) => (group._max.updatedAt ? [[group.userId, group._max.updatedAt]] : [])));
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
 * Locks the membership row until commit and reads it, so two changes to the
 * same person run one after the other and each audit event's `before` is
 * what the change replaced.
 */
export async function lockMember(
  tx: Prisma.TransactionClient,
  organizationId: string,
  memberId: string,
): Promise<MemberRecord> {
  await tx.$queryRaw`
    SELECT "id" FROM "members"
    WHERE "id" = ${memberId} AND "organization_id" = ${organizationId}
    FOR UPDATE
  `;
  return findMember(tx, organizationId, memberId);
}

export const memberTarget = (member: MemberRecord) => ({
  type: AuditTargetType.MEMBER,
  id: member.id,
  label: `${member.user.name} <${member.user.email}>`,
});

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
  residentRecord:
    "This email belongs to a tenant in this organization, so it can't be used for a staff login. Invite them with a different email.",
  alreadyMember: 'This person is already on the team.',
  deactivatedMember: 'This person is already on the team but deactivated. Reactivate them instead.',
} as const;

/**
 * Staff and app accounts never share an email: a resident or parking attendant
 * account belongs to exactly one organization and its own app, and a resident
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

  const resident = await tx.resident.findFirst({
    where: { organizationId, email: { equals: email, mode: 'insensitive' } },
    select: { id: true },
  });
  if (resident) throw new ConflictException(STAFF_EMAIL_MESSAGES.residentRecord);
}
