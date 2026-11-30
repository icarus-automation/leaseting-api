import { ConflictException, HttpException, Inject, Injectable } from '@nestjs/common';
import { isAPIError } from 'better-auth/api';
import { fromNodeHeaders } from 'better-auth/node';
import type { IncomingHttpHeaders } from 'node:http';

import { CREDENTIAL_PROVIDER_ID } from '../../core/auth/provisioning';
import { PrismaService } from '../../core/database/prisma.service';

/** The slice of the Better Auth instance that gives a signed-in user a password. */
export interface PasswordAuth {
  api: {
    setPassword(input: { headers: Headers; body: { newPassword: string } }): Promise<unknown>;
  };
  $context: Promise<{
    internalAdapter: { updatePassword(userId: string, password: string): Promise<unknown> };
    password: { hash(password: string): Promise<string> };
  }>;
}

export const PASSWORD_AUTH = Symbol('PASSWORD_AUTH');

export const ACCOUNT_PASSWORD_MESSAGES = {
  alreadySet: 'You already have a password. Use Forgot password to change it.',
} as const;

/**
 * The caller's own password. Someone who joined with Google has none and adds
 * one here; changing an existing password stays with the reset email.
 */
@Injectable()
export class AccountPasswordService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(PASSWORD_AUTH) private readonly passwordAuth: PasswordAuth,
  ) {}

  async hasPassword(userId: string): Promise<boolean> {
    const count = await this.prisma.account.count({
      where: { userId, providerId: CREDENTIAL_PROVIDER_ID, password: { not: null } },
    });
    return count > 0;
  }

  /** 409 when the caller already has a password. */
  async addPassword(userId: string, headers: IncomingHttpHeaders, newPassword: string): Promise<void> {
    const credentials = await this.prisma.account.findMany({
      where: { userId, providerId: CREDENTIAL_PROVIDER_ID },
      select: { password: true },
    });
    if (credentials.some((credential) => credential.password)) {
      throw new ConflictException(ACCOUNT_PASSWORD_MESSAGES.alreadySet);
    }

    await this.call(async () => {
      if (credentials.length === 0) {
        // Better Auth links a new credential account to the session's user.
        await this.passwordAuth.api.setPassword({ headers: fromNodeHeaders(headers), body: { newPassword } });
        return;
      }
      // An invited login's credential account has no password yet. setPassword
      // would add a second credential account beside it, so fill this one in.
      const context = await this.passwordAuth.$context;
      await context.internalAdapter.updatePassword(userId, await context.password.hash(newPassword));
    });
  }

  private async call(request: () => Promise<void>): Promise<void> {
    try {
      await request();
    } catch (error) {
      if (isAPIError(error)) throw new HttpException(error.body?.message ?? error.message, error.statusCode);
      throw error;
    }
  }
}
