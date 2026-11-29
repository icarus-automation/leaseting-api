import { getCurrentDBAdapterAsyncLocalStorage } from '@better-auth/core/context';
import { HttpException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { isAPIError } from 'better-auth/api';
import { fromNodeHeaders } from 'better-auth/node';
import type { IncomingHttpHeaders } from 'node:http';

import { PrismaService } from '../database/prisma.service';
import { deliverAfterCommit } from '../email/email-delivery';
import { runAcceptInvitationSession } from './accept-invitation-session';
import { auth } from './auth';
import { registerGoogleOrgAuth } from './google-auth';

export interface AuthInvitation {
  id: string;
  organizationId: string;
  email: string;
  role: string;
  status: string;
  expiresAt: Date;
  inviterId: string;
  createdAt: Date;
}

export interface AuthMember {
  id: string;
  organizationId: string;
  userId: string;
  role: string;
}

export interface InvitationInput {
  organizationId: string;
  email: string;
  /** `admin`, `member`, or a custom role's id: Better Auth checks the role exists in the organization. */
  role: string;
}

// Room for password hashing, which still runs inside the transaction.
const TRANSACTION_TIMEOUT_MS = 15_000;

/**
 * Better Auth's organization endpoints, called server-side as the signed-in
 * caller, and the transaction they write in. Call them inside
 * [runInTransaction] only: outside it they commit on their own, apart from
 * the audit event.
 */
@Injectable()
export class OrganizationAuthService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Runs `fn` in one Prisma transaction that Better Auth's writes join, with
   * the RLS organization context set for resident tables such as the audit log.
   *
   * Better Auth resolves its database handle through an AsyncLocalStorage
   * store and opens no transaction of its own while the store marks one
   * active. Binding an adapter for `tx` there routes every `auth.api` call made
   * inside `fn` through `tx`. Hooks it defers until commit run after it.
   */
  async runInTransaction<T>(organizationId: string, fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    const [context, storage] = await Promise.all([auth.$context, getCurrentDBAdapterAsyncLocalStorage()]);
    const pendingHooks: Array<() => Promise<void>> = [];

    const result = await deliverAfterCommit(() =>
      this.prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.current_org_id', ${organizationId}, true)`;
          const adapter = prismaAdapter(tx, { provider: 'postgresql' })(context.options);
          return storage.run({ adapter, pendingHooks, isTransactionActive: true }, () => fn(tx));
        },
        { timeout: TRANSACTION_TIMEOUT_MS },
      ),
    );

    for (const hook of pendingHooks) await hook();
    return result;
  }

  /**
   * Creates an invitation. The email is queued until this transaction commits
   * and a failed send does not roll the invitation back. Not for resending:
   * Better Auth's `resend` branch writes the new expiry through its base
   * adapter, outside [runInTransaction].
   */
  createInvitation(headers: IncomingHttpHeaders, input: InvitationInput): Promise<AuthInvitation> {
    return this.call(() => auth.api.createInvitation({ headers: fromNodeHeaders(headers), body: input }));
  }

  async cancelInvitation(headers: IncomingHttpHeaders, invitationId: string): Promise<void> {
    await this.call(() => auth.api.cancelInvitation({ headers: fromNodeHeaders(headers), body: { invitationId } }));
  }

  /**
   * `role` is a system role or a custom role's id; with dynamic access control
   * on, Better Auth refuses a name that is neither.
   */
  updateMemberRole(
    headers: IncomingHttpHeaders,
    input: { organizationId: string; memberId: string; role: string },
  ): Promise<AuthMember> {
    return this.call(() => auth.api.updateMemberRole({ headers: fromNodeHeaders(headers), body: input }));
  }

  /**
   * Accepts as the invitee, who has no session yet: Better Auth's endpoint
   * acts on the caller's session, so one is opened for the call and closed
   * again before commit. A failure rolls both back with the transaction.
   */
  async acceptInvitation(userId: string, invitationId: string): Promise<AuthMember> {
    const context = await auth.$context;
    const session = await runAcceptInvitationSession(() => context.internalAdapter.createSession(userId));

    const { member } = await this.call(() =>
      auth.api.acceptInvitation({
        headers: new Headers({ authorization: `Bearer ${session.token}` }),
        body: { invitationId },
      }),
    );

    await context.internalAdapter.deleteSession(session.token);
    return member;
  }

  private async call<T>(request: () => Promise<T>): Promise<T> {
    try {
      return await request();
    } catch (error) {
      if (isAPIError(error)) {
        throw new HttpException(error.body?.message ?? error.message, error.statusCode);
      }
      throw error;
    }
  }
}

registerGoogleOrgAuth((client) => new OrganizationAuthService(client as unknown as PrismaService));
