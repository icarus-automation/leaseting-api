import { Prisma } from '@prisma/client';

import { emailService } from '../email/email.service';
import {
  createSetPasswordToken,
  setPasswordExpiry,
  setPasswordIdentifier,
  setPasswordUrl,
} from './set-password-token';

const ORG_SELECT = { name: true, addressLine: true, city: true, contactEmail: true } as const;

/** Replaces the stored expiry, which makes every earlier set-password link fail. */
export async function replaceSetPasswordVerification(
  tx: Prisma.TransactionClient,
  userId: string,
  expiresAt: Date,
): Promise<string> {
  const identifier = setPasswordIdentifier(userId);
  await tx.verification.deleteMany({ where: { identifier } });
  await tx.verification.create({
    data: { identifier, value: String(expiresAt.getTime()), expiresAt },
  });
  return createSetPasswordToken({ userId, expiresAt });
}

export async function sendTenantInvite(
  tx: Prisma.TransactionClient,
  input: {
    organizationId: string;
    userId: string;
    email: string;
    tenantName: string;
    propertyName: string | null;
    unitNo: string | null;
  },
): Promise<void> {
  const org = await tx.organization.findUniqueOrThrow({
    where: { id: input.organizationId },
    select: ORG_SELECT,
  });
  const expiresAt = setPasswordExpiry();
  const token = await replaceSetPasswordVerification(tx, input.userId, expiresAt);
  await emailService.tenantInvite({
    to: input.email,
    replyTo: org.contactEmail,
    userId: input.userId,
    expiresAt,
    tenantName: input.tenantName,
    orgName: org.name,
    propertyName: input.propertyName,
    unitNo: input.unitNo,
    setPasswordUrl: setPasswordUrl(token),
  });
}

export async function sendStaffSetPasswordInvite(
  tx: Prisma.TransactionClient,
  input: {
    organizationId: string;
    userId: string;
    email: string;
    inviterName: string;
    roleLabel: string;
  },
): Promise<void> {
  const org = await tx.organization.findUniqueOrThrow({
    where: { id: input.organizationId },
    select: { name: true, contactEmail: true },
  });
  const expiresAt = setPasswordExpiry();
  const token = await replaceSetPasswordVerification(tx, input.userId, expiresAt);
  await emailService.staffInvite({
    to: input.email,
    replyTo: org.contactEmail,
    invitationId: input.userId,
    expiresAt,
    orgName: org.name,
    inviterName: input.inviterName,
    roleLabel: input.roleLabel,
    acceptUrl: setPasswordUrl(token),
  });
}
