import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { AuditAction, AuditTargetType, Prisma } from '@prisma/client';
import { verifyPassword } from 'better-auth/crypto';

import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { AuditEventsService } from '../audit-events/audit-events.service';
import { residencePropertyId } from '../privacy/privacy-consents.service';
import { DELETED_BY_TENANT, accessWords } from '../residents/resident-access-words';
import { PortalAccountContext } from './portal-session.service';

export const WRONG_PASSWORD_MESSAGE = 'That password is incorrect.';

/**
 * A resident deleting their own Residence Care account. Only the login goes:
 * the user with its password, every session on every device, its membership,
 * and the resident account that linked it. Residence Care registers no push
 * tokens yet; when it does, they belong in the same transaction.
 *
 * The resident record and everything recorded against it stay with the
 * organization: leases, bills, payments and their proofs, documents,
 * maintenance requests, consents, and the audit log. An active lease does not
 * stop it. Staff can give the resident a new login later.
 */
@Injectable()
export class PortalAccountService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditEventsService,
  ) {}

  /** The step before the confirm screen: is this the signed-in resident's password? Changes nothing. */
  async checkPassword(ctx: PortalAccountContext, password: string): Promise<{ ok: true }> {
    await this.assertPassword(ctx.userId, password);
    return { ok: true };
  }

  /** Deletes the login once the password checks out. A wrong one deletes nothing. */
  async deleteAccount(ctx: PortalAccountContext, password: string): Promise<{ deleted: true }> {
    await this.assertPassword(ctx.userId, password);

    await runInTenantTransaction(this.prisma, ctx.organizationId, async (tx) => {
      const { before } = await deleteResidentLogin(tx, ctx, new Date());
      const name = `${ctx.firstName} ${ctx.lastName}`.trim();
      await this.audit.record(tx, {
        organizationId: ctx.organizationId,
        action: AuditAction.RESIDENT_APP_ACCOUNT_DELETED,
        actor: { id: ctx.userId, name, email: ctx.email },
        target: { type: AuditTargetType.RESIDENT, id: ctx.residentId, label: name },
        propertyId: await residencePropertyId(tx, ctx.residentId),
        before: { status: before },
        after: { status: DELETED_BY_TENANT },
      });
    });

    return { deleted: true };
  }

  private async assertPassword(userId: string, password: string): Promise<void> {
    const credential = await this.prisma.account.findFirst({
      where: { userId, providerId: 'credential' },
      select: { password: true },
    });
    if (!credential?.password) throw new BadRequestException('Password sign-in is not available');

    const valid = await verifyPassword({ hash: credential.password, password });
    if (!valid) throw new BadRequestException(WRONG_PASSWORD_MESSAGE);
  }
}

/**
 * Removes a resident's login inside `tx`, which must carry the organization's
 * RLS context, and marks the resident with `deletedAt`. Writes nothing else:
 * the caller records the audit event in the same transaction. Answers how the
 * account read before, for that event. The prod seed uses it too.
 */
export async function deleteResidentLogin(
  tx: Prisma.TransactionClient,
  login: { userId: string; residentId: string },
  deletedAt: Date,
): Promise<{ before: string }> {
  const account = await tx.residentAccount.findUnique({
    where: { userId: login.userId },
    select: {
      id: true,
      residentId: true,
      status: true,
      user: { select: { accounts: { where: { providerId: 'credential' }, select: { password: true }, take: 1 } } },
    },
  });
  if (!account || account.residentId !== login.residentId) {
    throw new ForbiddenException('Residence Care access is not available');
  }

  // Sessions, the password, and the membership would cascade with the user;
  // deleting them first keeps what goes explicit.
  await tx.session.deleteMany({ where: { userId: login.userId } });
  await tx.account.deleteMany({ where: { userId: login.userId } });
  await tx.residentAccount.delete({ where: { id: account.id } });
  await tx.member.deleteMany({ where: { userId: login.userId } });
  await tx.user.delete({ where: { id: login.userId } });

  await tx.resident.update({
    where: { id: login.residentId },
    data: { appAccountDeletedAt: deletedAt },
  });

  const credential = account.user.accounts[0];
  return { before: accessWords(account.status, credential !== undefined && credential.password === null) };
}
