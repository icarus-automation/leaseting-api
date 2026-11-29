import {
  BadRequestException,
  ConflictException,
  GoneException,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { AuditAction, AuditTargetType, Prisma } from '@prisma/client';
import { verifyPassword } from 'better-auth/crypto';
import type { IncomingHttpHeaders } from 'node:http';

import { normalizeEmail } from '../../common/utils/email.util';
import { CustomRoleReader, findCustomRoles, permissionsInOrganization, roleNameOf } from '../../core/auth/custom-roles';
import { INVITATION_EMAIL_SENDER } from '../../core/auth/invitation-email.hook';
import type { InvitationEmailSender } from '../../core/auth/invitation-email.hook';
import { isInvitationTokenValid, readInvitationId } from '../../core/auth/invitation-token';
import { OrganizationAuthService } from '../../core/auth/organization-auth.service';
import { INVITATION_LIFETIME_SECONDS } from '../../core/auth/organization-roles';
import { PropertyScope } from '../../core/auth/property-scope';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { createCredentialUser } from '../../core/auth/provisioning';
import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { AuditActor, AuditEventsService } from '../audit-events/audit-events.service';
import { findRoleGrant } from '../roles/role-records';
import { AcceptInvitationDTO } from './dto/accept-invitation.dto';
import { CreateInvitationDTO } from './dto/create-invitation.dto';
import { applyInvitedPropertyAccess, assertInvitedRoleUsable } from './invitation-acceptance';
import { MemberRecord, assertEmailCanJoinAsStaff, findActorMember } from './member-records';
import { assertCanGiveProperties, assertCanInviteWithRole } from './member-policy';
import {
  PropertyAccessResponse,
  PropertyRef,
  assertAssignableProperties,
  findPropertyRefs,
  normalizePropertyIds,
  propertyAccessSnapshot,
  toPropertyAccess,
} from './property-access';

/** Better Auth's invitation statuses. */
const INVITATION_STATUS = {
  pending: 'pending',
  accepted: 'accepted',
  rejected: 'rejected',
  canceled: 'canceled',
} as const;

export type InvitationState = 'PENDING' | 'EXPIRED' | 'ACCEPTED' | 'REVOKED' | 'DECLINED';

export interface InvitationResponse {
  id: string;
  email: string;
  /** `admin`, `member`, or a custom role's id. */
  role: string;
  /** 'Admin', or the custom role's name. Null only if the role no longer exists. */
  roleName: string | null;
  /** `EXPIRED` is a pending invitation past `expiresAt`: resend or revoke it. */
  status: InvitationState;
  expiresAt: Date;
  createdAt: Date;
  invitedBy: { id: string; name: string } | null;
  /** The limits the new member gets on accept. */
  propertyAccess: PropertyAccessResponse;
}

export interface InvitationPreviewResponse {
  organizationId: string;
  email: string;
  role: string;
  roleName: string | null;
  organizationName: string;
  expiresAt: Date;
  /** True: ask for the account's current password. False: ask for a name and a new password. */
  hasAccount: boolean;
}

export interface AcceptedInvitationResponse {
  organizationId: string;
  organizationName: string;
  email: string;
  role: string;
  roleName: string | null;
  isNewAccount: boolean;
}

export const INVITATION_MESSAGES = {
  notFound: 'Invitation not found',
  invalidLink: 'This invitation link is not valid. It may have been replaced by a newer invitation email.',
  expired: 'This invitation has expired. Ask the person who invited you to send it again.',
  revoked: 'This invitation was revoked. Ask the person who invited you for a new one.',
  declined: 'This invitation was declined.',
  alreadyAccepted: 'This invitation was already accepted. Sign in instead.',
  alreadyInvited: 'This email already has a pending invitation. Resend it instead.',
  expiredInvitationExists: 'This email has an expired invitation. Resend it, or revoke it before inviting again.',
  nameRequired: 'Enter your name to create your account.',
  wrongPassword: 'That password does not match the Leaseting account for this email.',
  roleGone: "This invitation's role no longer exists. Revoke it and invite them again.",
} as const;

const INVITATION_SELECT = {
  id: true,
  organizationId: true,
  email: true,
  role: true,
  status: true,
  expiresAt: true,
  createdAt: true,
  propertyIds: true,
  user: { select: { id: true, name: true } },
} satisfies Prisma.InvitationSelect;

type InvitationRecord = Prisma.InvitationGetPayload<{ select: typeof INVITATION_SELECT }>;

/** What a response needs beyond the row, loaded once for a whole list. */
interface InvitationPresentation {
  roleName: string | null;
  propertyRefs: ReadonlyMap<string, PropertyRef>;
}

type InvitationReader = CustomRoleReader & Parameters<typeof findPropertyRefs>[0];

const isExpired = (invitation: { expiresAt: Date }) => invitation.expiresAt.getTime() <= Date.now();

function stateOf(invitation: InvitationRecord): InvitationState {
  switch (invitation.status) {
    case INVITATION_STATUS.accepted:
      return 'ACCEPTED';
    case INVITATION_STATUS.canceled:
      return 'REVOKED';
    case INVITATION_STATUS.rejected:
      return 'DECLINED';
    default:
      return isExpired(invitation) ? 'EXPIRED' : 'PENDING';
  }
}

function toInvitationResponse(invitation: InvitationRecord, presentation: InvitationPresentation): InvitationResponse {
  return {
    id: invitation.id,
    email: invitation.email,
    role: invitation.role ?? '',
    roleName: presentation.roleName,
    status: stateOf(invitation),
    expiresAt: invitation.expiresAt,
    createdAt: invitation.createdAt,
    invitedBy: invitation.user,
    propertyAccess: toPropertyAccess(invitation.propertyIds, presentation.propertyRefs),
  };
}

const invitationTarget = (invitation: { id: string; email: string }) => ({
  type: AuditTargetType.INVITATION,
  id: invitation.id,
  label: invitation.email,
});

/** Refuses an invitation that can no longer change: accepted, revoked or declined. */
function assertOpen(invitation: InvitationRecord): void {
  if (invitation.status === INVITATION_STATUS.accepted) throw new ConflictException(INVITATION_MESSAGES.alreadyAccepted);
  if (invitation.status === INVITATION_STATUS.canceled) throw new GoneException(INVITATION_MESSAGES.revoked);
  if (invitation.status !== INVITATION_STATUS.pending) throw new GoneException(INVITATION_MESSAGES.declined);
}

/**
 * Invitations to join the active organization as staff, and their public
 * accept flow. Invites give `admin`, `member` or an active custom role, and
 * optionally property limits; ownership moves by transfer. Every change and
 * its audit event commit together.
 */
@Injectable()
export class InvitationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantPrisma: TenantPrismaService,
    private readonly propertyScope: PropertyScopeService,
    private readonly organizationAuth: OrganizationAuthService,
    private readonly auditEvents: AuditEventsService,
    @Inject(INVITATION_EMAIL_SENDER) private readonly sendInvitationEmail: InvitationEmailSender,
  ) {}

  /** Open invitations, expired ones included so they can be resent. */
  async getPendingInvitations(): Promise<InvitationResponse[]> {
    const organizationId = this.tenantPrisma.organizationId;
    const invitations = await this.prisma.invitation.findMany({
      where: { organizationId, status: INVITATION_STATUS.pending },
      select: INVITATION_SELECT,
      orderBy: { createdAt: 'desc' },
    });
    return this.present(this.tenantPrisma.client, organizationId, invitations, await this.propertyScope.resolve());
  }

  async createInvitation(
    actor: AuditActor,
    body: CreateInvitationDTO,
    headers: IncomingHttpHeaders,
  ): Promise<InvitationResponse> {
    const organizationId = this.tenantPrisma.organizationId;
    const email = normalizeEmail(body.email);
    const propertyIds = normalizePropertyIds(body.propertyIds ?? []);

    return this.organizationAuth.runInTransaction(organizationId, async (tx) => {
      const actorMember = await findActorMember(tx, organizationId, actor.id);
      // A custom role stays locked until commit, so it can't be deleted or
      // turned off while the invitation for it is written.
      const role = await findRoleGrant(tx, organizationId, body.role);
      assertCanInviteWithRole(actorMember, role, await permissionsInOrganization(tx, organizationId, actorMember.role));
      const actorScope = this.scopeOf(actorMember);
      assertCanGiveProperties(actorScope, propertyIds);
      await assertAssignableProperties(tx, organizationId, propertyIds);
      await assertEmailCanJoinAsStaff(tx, organizationId, email);
      await this.assertNoOpenInvitation(tx, organizationId, email);

      const invitation = await this.organizationAuth.createInvitation(headers, {
        organizationId,
        email,
        role: role.id,
      });
      if (propertyIds.length > 0) {
        await tx.invitation.update({ where: { id: invitation.id }, data: { propertyIds } });
      }

      const propertyRefs = await findPropertyRefs(tx, organizationId, propertyIds, PropertyScope.ALL);
      await this.auditEvents.record(tx, {
        organizationId,
        action: AuditAction.INVITATION_CREATED,
        actor,
        target: invitationTarget(invitation),
        after: {
          email,
          role: role.id,
          roleName: role.name,
          expiresAt: invitation.expiresAt.toISOString(),
          ...propertyAccessSnapshot(propertyIds, propertyRefs),
        },
      });

      return toInvitationResponse(
        { ...invitation, propertyIds, user: { id: actor.id, name: actor.name } },
        { roleName: role.name, propertyRefs },
      );
    });
  }

  /**
   * Re-sends the email with a fresh 7-day expiry, expired invitations included.
   * Earlier links stop working. Done here rather than through Better Auth's
   * `resend`, which writes the expiry outside this transaction and skips
   * expired invitations.
   */
  async resendInvitation(actor: AuditActor, invitationId: string): Promise<InvitationResponse> {
    const organizationId = this.tenantPrisma.organizationId;

    return this.organizationAuth.runInTransaction(organizationId, async (tx) => {
      const actorMember = await findActorMember(tx, organizationId, actor.id);
      const invitation = await this.findInvitation(tx, organizationId, invitationId);
      assertOpen(invitation);
      await this.assertCanHandle(tx, organizationId, actorMember, invitation, 'resend');
      await assertEmailCanJoinAsStaff(tx, organizationId, invitation.email);
      const before = { expiresAt: invitation.expiresAt.toISOString() };

      const expiresAt = new Date(Date.now() + INVITATION_LIFETIME_SECONDS * 1000);
      await tx.invitation.update({ where: { id: invitation.id }, data: { expiresAt } });
      const organization = await tx.organization.findUniqueOrThrow({
        where: { id: organizationId },
        select: { name: true, contactEmail: true },
      });
      await this.sendInvitationEmail({
        email: invitation.email,
        organization,
        invitation: { id: invitation.id, role: invitation.role ?? '', expiresAt },
        inviter: { user: { name: actor.name } },
      });

      await this.auditEvents.record(tx, {
        organizationId,
        action: AuditAction.INVITATION_RESENT,
        actor,
        target: invitationTarget(invitation),
        before,
        after: { expiresAt: expiresAt.toISOString() },
      });

      const [response] = await this.present(tx, organizationId, [{ ...invitation, expiresAt }], this.scopeOf(actorMember));
      return response;
    });
  }

  async revokeInvitation(
    actor: AuditActor,
    invitationId: string,
    headers: IncomingHttpHeaders,
  ): Promise<InvitationResponse> {
    const organizationId = this.tenantPrisma.organizationId;

    return this.organizationAuth.runInTransaction(organizationId, async (tx) => {
      const actorMember = await findActorMember(tx, organizationId, actor.id);
      const invitation = await this.findInvitation(tx, organizationId, invitationId);
      assertOpen(invitation);
      await this.assertCanHandle(tx, organizationId, actorMember, invitation, 'revoke');
      const before = { status: invitation.status, expiresAt: invitation.expiresAt.toISOString() };

      await this.organizationAuth.cancelInvitation(headers, invitation.id);
      await this.auditEvents.record(tx, {
        organizationId,
        action: AuditAction.INVITATION_REVOKED,
        actor,
        target: invitationTarget(invitation),
        before,
        after: { status: INVITATION_STATUS.canceled },
      });

      const [response] = await this.present(
        tx,
        organizationId,
        [{ ...invitation, status: INVITATION_STATUS.canceled }],
        this.scopeOf(actorMember),
      );
      return response;
    });
  }

  /** What the accept page shows before asking for a password. Public: the token is the credential. */
  async previewInvitation(token: string): Promise<InvitationPreviewResponse> {
    const invitation = await this.findAcceptableInvitation(token);
    const account = await this.prisma.user.findUnique({ where: { email: invitation.email }, select: { id: true } });
    const role = invitation.role ?? '';

    return {
      organizationId: invitation.organizationId,
      email: invitation.email,
      role,
      roleName: roleNameOf(role, await findCustomRoles(this.prisma, invitation.organizationId, [role])),
      organizationName: invitation.organization.name,
      expiresAt: invitation.expiresAt,
      hasAccount: Boolean(account),
    };
  }

  /**
   * Joins the organization. A new email gets an account with the given name
   * and password; an existing account proves itself with its current
   * password. Better Auth then turns the invitation into the membership, and
   * the invitation's property limits move onto it.
   */
  async acceptInvitation(body: AcceptInvitationDTO): Promise<AcceptedInvitationResponse> {
    const invitation = await this.findAcceptableInvitation(body.token);
    const { organizationId, email } = invitation;

    return this.organizationAuth.runInTransaction(organizationId, async (tx) => {
      await assertEmailCanJoinAsStaff(tx, organizationId, email);
      await assertInvitedRoleUsable(tx, organizationId, invitation.role ?? '');

      const existing = await tx.user.findUnique({
        where: { email },
        select: { id: true, name: true, email: true, emailVerified: true },
      });
      const user = existing
        ? await this.confirmExistingAccount(tx, existing, body.password)
        : await this.createInvitedAccount(tx, email, body);

      const member = await this.organizationAuth.acceptInvitation(user.id, invitation.id);
      await applyInvitedPropertyAccess(tx, member.id, invitation.propertyIds);
      const roleName = roleNameOf(member.role, await findCustomRoles(tx, organizationId, [member.role]));
      await this.auditEvents.record(tx, {
        organizationId,
        action: AuditAction.INVITATION_ACCEPTED,
        actor: { id: user.id, name: user.name, email: user.email },
        target: { type: AuditTargetType.MEMBER, id: member.id, label: `${user.name} <${user.email}>` },
        before: { invitationId: invitation.id, status: INVITATION_STATUS.pending },
        after: {
          status: INVITATION_STATUS.accepted,
          role: member.role,
          roleName,
          isNewAccount: !existing,
          propertyIds: invitation.propertyIds,
        },
      });

      return {
        organizationId,
        organizationName: invitation.organization.name,
        email,
        role: member.role,
        roleName,
        isNewAccount: !existing,
      };
    });
  }

  /**
   * Resending or revoking an invitation takes what sending it took: its role
   * within your own, and its properties within yours. A custom role deleted
   * since then gives nothing, so the invitation can still be revoked, but
   * resending it would only lead to a refused accept.
   */
  private async assertCanHandle(
    tx: Prisma.TransactionClient,
    organizationId: string,
    actorMember: MemberRecord,
    invitation: InvitationRecord,
    action: 'resend' | 'revoke',
  ): Promise<void> {
    assertCanGiveProperties(this.scopeOf(actorMember), invitation.propertyIds);

    const role = await findRoleGrant(tx, organizationId, invitation.role ?? '').catch((error: unknown) => {
      if (!(error instanceof NotFoundException)) throw error;
      if (action === 'resend') throw new ConflictException(INVITATION_MESSAGES.roleGone);
      return null;
    });
    if (!role) return;

    const actorPermissions = await permissionsInOrganization(tx, organizationId, actorMember.role);
    // An inactive role may still be resent or revoked: accepting it is what refuses.
    assertCanInviteWithRole(actorMember, { ...role, isActive: true }, actorPermissions);
  }

  private async present(
    db: InvitationReader,
    organizationId: string,
    invitations: InvitationRecord[],
    viewer: PropertyScope,
  ): Promise<InvitationResponse[]> {
    const customRoles = await findCustomRoles(
      db,
      organizationId,
      invitations.map((invitation) => invitation.role),
    );
    const propertyRefs = await findPropertyRefs(
      db,
      organizationId,
      invitations.flatMap((invitation) => invitation.propertyIds),
      viewer,
    );
    return invitations.map((invitation) =>
      toInvitationResponse(invitation, { roleName: roleNameOf(invitation.role, customRoles), propertyRefs }),
    );
  }

  private scopeOf(member: MemberRecord): PropertyScope {
    return PropertyScope.forMember(member.role, member.propertyIds);
  }

  private async findInvitation(
    tx: Prisma.TransactionClient,
    organizationId: string,
    invitationId: string,
  ): Promise<InvitationRecord> {
    const invitation = await tx.invitation.findFirst({
      where: { id: invitationId, organizationId },
      select: INVITATION_SELECT,
    });
    if (!invitation) throw new NotFoundException(INVITATION_MESSAGES.notFound);
    return invitation;
  }

  /** One open invitation per email: an existing one is resent or revoked, not duplicated. */
  private async assertNoOpenInvitation(tx: Prisma.TransactionClient, organizationId: string, email: string) {
    const open = await tx.invitation.findFirst({
      where: { organizationId, email, status: INVITATION_STATUS.pending },
      select: { expiresAt: true },
    });
    if (!open) return;
    throw new ConflictException(
      isExpired(open) ? INVITATION_MESSAGES.expiredInvitationExists : INVITATION_MESSAGES.alreadyInvited,
    );
  }

  private async findAcceptableInvitation(token: string) {
    const invitationId = readInvitationId(token);
    const invitation = invitationId
      ? await this.prisma.invitation.findUnique({
          where: { id: invitationId },
          select: { ...INVITATION_SELECT, organization: { select: { name: true } } },
        })
      : null;
    if (!invitation || !isInvitationTokenValid(token, invitation)) {
      throw new NotFoundException(INVITATION_MESSAGES.invalidLink);
    }

    assertOpen(invitation);
    if (isExpired(invitation)) throw new GoneException(INVITATION_MESSAGES.expired);
    return invitation;
  }

  private async confirmExistingAccount(
    tx: Prisma.TransactionClient,
    user: { id: string; name: string; email: string; emailVerified: boolean },
    password: string,
  ) {
    const account = await tx.account.findFirst({
      where: { userId: user.id, providerId: 'credential' },
      select: { password: true },
    });
    const matches = account?.password ? await verifyPassword({ hash: account.password, password }) : false;
    if (!matches) throw new UnauthorizedException(INVITATION_MESSAGES.wrongPassword);

    // Opening the emailed link proves the address, which Better Auth requires before accepting.
    if (!user.emailVerified) await tx.user.update({ where: { id: user.id }, data: { emailVerified: true } });
    return user;
  }

  private async createInvitedAccount(tx: Prisma.TransactionClient, email: string, body: AcceptInvitationDTO) {
    if (!body.name) throw new BadRequestException(INVITATION_MESSAGES.nameRequired);
    return createCredentialUser(tx, { name: body.name, email, password: body.password });
  }
}
