import { HttpException, Logger } from '@nestjs/common';

import { emailService } from '../email/email.service';
import { env } from '../config/env.config';

/** Better Auth's reset token lifetime. The email shows the same window. */
export const RESET_PASSWORD_EXPIRES_IN_SECONDS = 3600;

export function resetPasswordUrl(token: string, baseUrl = env.STAFF_APP_URL): string {
  return `${baseUrl.replace(/\/+$/, '')}/reset-password?token=${encodeURIComponent(token)}`;
}

/**
 * Asks Better Auth for a real reset token. `sendResetPassword` in auth.ts
 * turns that token into the password-reset email. Do not call this with a
 * made-up token.
 */
export async function requestPasswordReset(email: string): Promise<void> {
  const { auth } = await import('./auth.js');
  try {
    await auth.api.requestPasswordReset({ body: { email } });
  } catch (error) {
    if (isBetterAuthError(error)) {
      throw new HttpException(error.body?.message ?? error.message, error.statusCode);
    }
    throw error;
  }
}

const logger = new Logger('PasswordResetEmail');

function isBetterAuthError(
  error: unknown,
): error is { statusCode: number; message: string; body?: { message?: string } } {
  if (typeof error !== 'object' || error === null || !('statusCode' in error)) return false;
  return typeof error.statusCode === 'number';
}

/** Used by Better Auth's `sendResetPassword`. Never throws. */
export async function deliverPasswordReset(user: { id: string; email: string; name: string }, token: string): Promise<void> {
  try {
    const { prisma } = await import('../database/prisma.client.js');
    const memberships = await prisma.member.findMany({
      where: { userId: user.id },
      select: { organization: { select: { contactEmail: true } } },
    });
    const replyTo = memberships
      .map((membership) => membership.organization.contactEmail?.trim())
      .find((email): email is string => Boolean(email));
    await emailService.passwordReset({
      to: user.email,
      replyTo: replyTo ?? null,
      name: user.name,
      token,
      expiresAt: new Date(Date.now() + RESET_PASSWORD_EXPIRES_IN_SECONDS * 1000),
      resetUrl: resetPasswordUrl(token),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    logger.error(`Password reset email was not queued for ${user.email}: ${reason}`);
  }
}
