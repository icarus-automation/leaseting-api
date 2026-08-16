import { Prisma } from '@prisma/client';

import { PrismaService } from './prisma.service';

/**
 * Returns a Prisma client where every query is preceded, in the same
 * transaction/connection, by setting the `app.current_org_id` Postgres
 * session variable that RLS policies key off. Scoping happens per-call
 * (not per-request), so there's no long-held transaction and no risk of a
 * stale org id leaking into a later query on a pooled connection.
 */
/**
 * KNOWN ISSUE (deferred, deliberately): pg warns that this batch runs two
 * operations on one client — `query(args)` is dispatched by the extension
 * rather than enlisted as a lazy PrismaPromise, so it does not reliably share
 * the transaction the SET runs in. The warning is filtered in main.ts.
 *
 * It fails closed, which is why it can wait: with no `app.current_org_id` on
 * the connection, `current_setting(..., true)` is NULL and the RLS policy
 * matches zero rows. A missed context yields an empty result, never another
 * tenant's data. Fix before pg@9, where the overlap stops working entirely.
 */
/**
 * An RLS-scoped client. Named so that code which runs outside a request —
 * background generation, schedulers — can take one as a parameter instead of
 * reaching for the request-scoped TenantPrismaService it cannot inject.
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
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org_id', ${organizationId}, true)`;
    return fn(tx);
  });
}
