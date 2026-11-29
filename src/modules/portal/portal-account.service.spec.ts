import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { AuditAction, AuditTargetType, ResidentAccountStatus } from '@prisma/client';
import { hashPassword } from 'better-auth/crypto';

import { PrismaService } from '../../core/database/prisma.service';
import { PortalAccountService, WRONG_PASSWORD_MESSAGE } from './portal-account.service';
import { PortalAccountContext } from './portal-session.service';

// Better Auth's own module is ESM Jest cannot load. This stand-in hashes the
// same way (scrypt, `salt:key`), so the check below compares real hashes.
jest.mock('better-auth/crypto', () => {
  const { randomBytes, scryptSync, timingSafeEqual } = jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    hashPassword: (password: string) => {
      const salt = randomBytes(16).toString('hex');
      return Promise.resolve(`${salt}:${scryptSync(password, salt, 64).toString('hex')}`);
    },
    verifyPassword: ({ hash, password }: { hash: string; password: string }) => {
      const [salt, key] = hash.split(':');
      return Promise.resolve(timingSafeEqual(Buffer.from(key, 'hex'), scryptSync(password, salt, 64)));
    },
  };
});

type Handler = (args: unknown) => unknown;

/**
 * A transaction that records every model call made on it. Models without a
 * handler answer null, so a read the service did not expect stays harmless
 * and still shows up in `calls`.
 */
function recordingTx(handlers: Record<string, Handler>) {
  const calls: { call: string; args: unknown }[] = [];
  const tx = new Proxy(
    { $executeRaw: jest.fn().mockResolvedValue(1) },
    {
      get(target: Record<string, unknown>, model: string) {
        if (model in target) return target[model];
        return new Proxy(
          {},
          {
            get(_, method: string) {
              return (args: unknown) => {
                const call = `${model}.${method}`;
                calls.push({ call, args });
                return Promise.resolve(handlers[call] ? handlers[call](args) : null);
              };
            },
          },
        );
      },
    },
  );
  return { tx, calls, names: () => calls.map((entry) => entry.call) };
}

/** Every record a tenant leaves behind. Deleting the app account must not write to any of them. */
const KEPT_MODELS = [
  'lease',
  'bill',
  'payment',
  'paymentSubmission',
  'residentDocument',
  'maintenanceRequest',
  'privacyConsent',
  'unitOwnership',
  'parkingPass',
  'residentOnboarding',
  'auditEvent',
];

const READS = ['findUnique', 'findFirst', 'findMany', 'count'];

describe('PortalAccountService', () => {
  const ctx: PortalAccountContext = {
    userId: 'user-ada',
    residentId: 'resident-1',
    organizationId: 'org-1',
    email: 'ada@example.com',
    firstName: 'Ada',
    lastName: 'Lovelace',
  };

  let passwordHash: string;
  beforeAll(async () => {
    passwordHash = await hashPassword('correct horse battery');
  });

  function setup(options: { account?: unknown; credential?: { password: string | null } | null } = {}) {
    const recording = recordingTx({
      'residentAccount.findUnique': () =>
        options.account === undefined
          ? {
              id: 'account-1',
              residentId: 'resident-1',
              status: ResidentAccountStatus.ACTIVE,
              user: { accounts: [{ password: 'hash' }] },
            }
          : options.account,
      'lease.findFirst': () => ({ unit: { propertyId: 'property-1' } }),
    });
    const prisma = {
      account: {
        findFirst: jest
          .fn()
          .mockResolvedValue(options.credential === undefined ? { password: passwordHash } : options.credential),
      },
      $transaction: jest.fn((fn: (tx: unknown) => unknown) => fn(recording.tx)),
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new PortalAccountService(prisma as unknown as PrismaService, audit as never);
    return { service, prisma, audit, ...recording };
  }

  describe('the password check', () => {
    it('passes the signed-in resident’s own password and changes nothing', async () => {
      const { service, prisma } = setup();

      await expect(service.checkPassword(ctx, 'correct horse battery')).resolves.toEqual({ ok: true });

      expect(prisma.account.findFirst).toHaveBeenCalledWith({
        where: { userId: 'user-ada', providerId: 'credential' },
        select: { password: true },
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('refuses a wrong password', async () => {
      const { service } = setup();

      await expect(service.checkPassword(ctx, 'correct horse battery!')).rejects.toThrow(
        new BadRequestException(WRONG_PASSWORD_MESSAGE),
      );
    });
  });

  describe('deleting the app account', () => {
    it('never deletes on a wrong password', async () => {
      const { service, prisma, audit, calls } = setup();

      await expect(service.deleteAccount(ctx, 'Correct horse battery')).rejects.toThrow(
        new BadRequestException(WRONG_PASSWORD_MESSAGE),
      );

      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(calls).toEqual([]);
      expect(audit.record).not.toHaveBeenCalled();
    });

    it('never deletes a login that has no password to check', async () => {
      const { service, prisma } = setup({ credential: null });

      await expect(service.deleteAccount(ctx, 'anything')).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('removes the password, every session on every device, and the membership, then the login itself', async () => {
      const { service, names, calls } = setup();

      await expect(service.deleteAccount(ctx, 'correct horse battery')).resolves.toEqual({ deleted: true });

      const writes = names().filter((name) => !READS.includes(name.split('.')[1]));
      expect(writes).toEqual([
        'session.deleteMany',
        'account.deleteMany',
        'residentAccount.delete',
        'member.deleteMany',
        'user.delete',
        'resident.update',
      ]);
      const argsOf = (name: string) => calls.find((entry) => entry.call === name)?.args;
      // Every session of the user, not only this one: other phones are signed out too.
      expect(argsOf('session.deleteMany')).toEqual({ where: { userId: 'user-ada' } });
      expect(argsOf('account.deleteMany')).toEqual({ where: { userId: 'user-ada' } });
      expect(argsOf('residentAccount.delete')).toEqual({ where: { id: 'account-1' } });
      expect(argsOf('member.deleteMany')).toEqual({ where: { userId: 'user-ada' } });
      expect(argsOf('user.delete')).toEqual({ where: { id: 'user-ada' } });
    });

    it('keeps the resident record and everything recorded against it', async () => {
      const { service, calls } = setup();

      await service.deleteAccount(ctx, 'correct horse battery');

      const touchedKept = calls.filter(({ call }) => {
        const [model, method] = call.split('.');
        return KEPT_MODELS.includes(model) && !READS.includes(method);
      });
      expect(touchedKept).toEqual([]);

      // The resident row only learns when its app account went; nothing else on it changes.
      const residentWrites = calls.filter(({ call }) => call.startsWith('resident.'));
      expect(residentWrites).toEqual([
        {
          call: 'resident.update',
          args: { where: { id: 'resident-1' }, data: { appAccountDeletedAt: expect.any(Date) as Date } },
        },
      ]);
    });

    it('logs the deletion with the tenant as the actor, in the same transaction', async () => {
      const { service, audit, tx } = setup();

      await service.deleteAccount(ctx, 'correct horse battery');

      expect(audit.record).toHaveBeenCalledTimes(1);
      // The deletion's own transaction, so the log and the deletion commit or fail together.
      const [recordedIn, event] = audit.record.mock.calls[0] as [unknown, unknown];
      expect(recordedIn).toBe(tx);
      expect(event).toEqual({
        organizationId: 'org-1',
        action: AuditAction.RESIDENT_APP_ACCOUNT_DELETED,
        actor: { id: 'user-ada', name: 'Ada Lovelace', email: 'ada@example.com' },
        target: { type: AuditTargetType.RESIDENT, id: 'resident-1', label: 'Ada Lovelace' },
        propertyId: 'property-1',
        before: { status: 'Active' },
        after: { status: 'Deleted by tenant' },
      });
    });

    it('goes ahead while the tenant is still invited', async () => {
      const { service, audit, names } = setup({
        account: {
          id: 'account-1',
          residentId: 'resident-1',
          status: ResidentAccountStatus.ACTIVE,
          user: { accounts: [{ password: null }] },
        },
      });

      await expect(service.deleteAccount(ctx, 'correct horse battery')).resolves.toEqual({
        deleted: true,
      });

      expect(names()).toContain('user.delete');
      expect(audit.record).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ before: { status: 'Invited' }, propertyId: 'property-1' }),
      );
    });

    it('refuses when the login no longer belongs to this resident, and deletes nothing', async () => {
      const { service, names, audit } = setup({ account: null });

      await expect(service.deleteAccount(ctx, 'correct horse battery')).rejects.toBeInstanceOf(ForbiddenException);

      expect(names()).toEqual(['residentAccount.findUnique']);
      expect(audit.record).not.toHaveBeenCalled();
    });
  });
});
