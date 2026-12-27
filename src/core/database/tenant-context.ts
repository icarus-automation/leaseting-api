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

/** Where a raw read runs: `TenantPrismaService` in a request. */
export interface TenantQuerySource {
  client: Pick<TenantClient, '$transaction' | '$executeRaw' | '$queryRaw'>;
  organizationId: string;
}

/**
 * One raw read with the RLS organization set. The `withTenantContext` client scopes model
 * calls only, so the batch sets the organization on the connection the query runs on.
 * `workMem`, such as `16MB`, raises Postgres's work_mem for this read alone.
 */
export async function queryAsTenant<Row>(
  { client, organizationId }: TenantQuerySource,
  query: Prisma.Sql,
  { workMem }: { workMem?: string } = {},
): Promise<Row[]> {
  const settings = workMem
    ? client.$executeRaw`SELECT set_config('app.current_org_id', ${organizationId}, true), set_config('work_mem', ${workMem}, true)`
    : client.$executeRaw`SELECT set_config('app.current_org_id', ${organizationId}, true)`;
  const [, rows] = await client.$transaction([
    settings,
    client.$queryRaw<Row[]>(query),
  ]);
  return rows;
}

/**
 * Reads that don't depend on each other, in one transaction with the RLS organization set: one
 * BEGIN, set_config and COMMIT for all of them. Build every read on the `db` passed in. The
 * `withTenantContext` client would open a transaction of its own for each.
 */
export async function readTogether<Reads extends Prisma.PrismaPromise<unknown>[]>(
  prisma: PrismaService,
  organizationId: string,
  reads: (db: PrismaService) => [...Reads],
): Promise<{ [Index in keyof Reads]: Awaited<Reads[Index]> }> {
  const [, ...results] = await prisma.$transaction([
    prisma.$executeRaw`SELECT set_config('app.current_org_id', ${organizationId}, true)`,
    ...reads(prisma),
  ]);
  return results as { [Index in keyof Reads]: Awaited<Reads[Index]> };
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
