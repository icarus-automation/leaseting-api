import { Prisma } from '@prisma/client';

import { deliverAfterCommit } from '../email/email-delivery';
import { PrismaService } from './prisma.service';

/**
 * Returns a Prisma client where every query is preceded, in the same
 * transaction/connection, by setting the `app.current_org_id` Postgres
 * session variable that RLS policies key off. Scoping happens per-call
 * (not per-request), so there's no long-held transaction and no risk of a
 * stale org id leaking into a later query on a pooled connection.
 */
export type TenantClient = ReturnType<typeof withTenantContext>;

export function withTenantContext(prisma: PrismaService, organizationId: string) {
  return prisma.$extends({
    query: {
      $allModels: {
        async $allOperations({ args, query }) {
          const [, result] = await prisma.$transaction([
            prisma.$executeRaw`SELECT set_config('app.current_org_id', ${organizationId}, true)`,
            query(args),
          ]);
          return result;
        },
      },
    },
  });
}

/**
 * Interactive transaction with the RLS org context set on its connection.
 * Use this for multi-statement tenant-scoped writes that must be atomic
 * (e.g. check-then-create): the withTenantContext client above wraps every
 * operation in its own batch transaction, so it cannot compose with
 * prisma.$transaction — queries inside must go through the `tx` handle.
 */
export function runInTenantTransaction<T>(
  prisma: PrismaService,
  organizationId: string,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return deliverAfterCommit(() =>
    prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org_id', ${organizationId}, true)`;
      return fn(tx);
    }),
  );
}
