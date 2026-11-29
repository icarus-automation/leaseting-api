import { GoneException, Injectable, NotFoundException } from '@nestjs/common';
import { hashPassword } from 'better-auth/crypto';

import {
  isSetPasswordTokenValid,
  readSetPasswordUserId,
  setPasswordIdentifier,
} from '../../core/auth/set-password-token';
import { PrismaService } from '../../core/database/prisma.service';

@Injectable()
export class SetPasswordService {
  constructor(private readonly prisma: PrismaService) {}

  /** Sets the credential password and retires the link. */
  async setPassword(token: string, password: string): Promise<{ ok: true }> {
    const userId = readSetPasswordUserId(token);
    if (!userId) throw new NotFoundException('This link is not valid.');

    const identifier = setPasswordIdentifier(userId);
    await this.prisma.$transaction(async (tx) => {
      const row = await tx.verification.findFirst({ where: { identifier } });
      if (!row) throw new NotFoundException('This link is not valid.');
      const expiresAt = new Date(Number(row.value));
      if (Number.isNaN(expiresAt.getTime()) || !isSetPasswordTokenValid(token, { userId, expiresAt })) {
        throw new NotFoundException('This link is not valid.');
      }
      if (expiresAt.getTime() <= Date.now()) throw new GoneException('This link has expired.');

      const updated = await tx.account.updateMany({
        where: { userId, providerId: 'credential' },
        data: { password: await hashPassword(password) },
      });
      if (updated.count === 0) throw new NotFoundException('This link is not valid.');
      await tx.verification.deleteMany({ where: { identifier } });
    });

    return { ok: true };
  }
}
