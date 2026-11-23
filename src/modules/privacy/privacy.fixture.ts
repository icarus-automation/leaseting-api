import { Prisma, PrivacyConsent, PrivacyNoticeVersion } from '@prisma/client';

import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';

/**
 * An in-memory stand-in for the notice and consent tables, for unit tests.
 * It keeps the two rules the database enforces that the services lean on:
 * one row per organization and version, and one Residence Care agreement per
 * resident and version.
 */
export interface PrivacyStore {
  organization: { id: string; name: string; slug: string; logo: string | null; addressLine: string | null; city: string | null };
  versions: PrivacyNoticeVersion[];
  consents: PrivacyConsent[];
  tx: Prisma.TransactionClient;
  prisma: PrismaService;
  tenantPrisma: TenantPrismaService;
  /** Publishes the next version directly, as another staff member would. */
  publishVersion(body: string, at?: Date): PrivacyNoticeVersion;
}

type Row = Record<string, unknown>;

function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, expected]) => {
    if (expected === undefined) return true;
    if (expected && typeof expected === 'object' && !(expected instanceof Date)) {
      const { not } = expected as { not?: unknown };
      return row[key] !== not;
    }
    return row[key] === expected;
  });
}

function sortBy<T extends Row>(rows: T[], orderBy: Row | Row[] | undefined): T[] {
  const orders = (Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : []).flatMap((order) =>
    Object.entries(order),
  );
  return [...rows].sort((a, b) => {
    for (const [key, direction] of orders) {
      const left = a[key] as number | Date | string;
      const right = b[key] as number | Date | string;
      if (left < right) return direction === 'asc' ? -1 : 1;
      if (left > right) return direction === 'asc' ? 1 : -1;
    }
    return 0;
  });
}

function uniqueViolation(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'test' });
}

export function privacyStore(): PrivacyStore {
  const organization = {
    id: 'org-1',
    name: 'Brickstone Living',
    slug: 'brickstone-living',
    logo: null,
    addressLine: '624 Quezon Ave.',
    city: 'Quezon City',
  };
  const versions: PrivacyNoticeVersion[] = [];
  const consents: PrivacyConsent[] = [];
  let sequence = 0;
  const nextId = (prefix: string) => `${prefix}-${++sequence}`;

  const withNotice = (consent: PrivacyConsent) => {
    const notice = versions.find((version) => version.id === consent.noticeVersionId)!;
    return { ...consent, noticeVersion: { id: notice.id, version: notice.version, publishedAt: notice.publishedAt } };
  };

  const insertVersion = (data: Partial<PrivacyNoticeVersion>): PrivacyNoticeVersion => {
    if (versions.some((row) => row.organizationId === data.organizationId && row.version === data.version)) {
      throw uniqueViolation();
    }
    const row = {
      id: nextId('notice'),
      isStarter: false,
      publishedAt: new Date(Date.UTC(2026, 10, 1, 0, sequence)),
      publishedById: null,
      publishedByName: null,
      publishedByEmail: null,
      ...data,
    } as PrivacyNoticeVersion;
    versions.push(row);
    return row;
  };

  const tx = {
    $executeRaw: () => Promise.resolve(0),
    organization: {
      findUnique: (({ where }: { where: { id?: string; slug?: string } }) =>
        Promise.resolve(where.id === organization.id || where.slug === organization.slug ? organization : null)
      ),
    },
    privacyNoticeVersion: {
      findFirst: (({ where, orderBy }: { where: Row; orderBy?: Row }) =>
        Promise.resolve(sortBy(versions.filter((row) => matches(row, where)), orderBy)[0] ?? null)
      ),
      findMany: (({ where, orderBy }: { where: Row; orderBy?: Row }) =>
        Promise.resolve(sortBy(versions.filter((row) => matches(row, where)), orderBy))
      ),
      createMany: (({ data, skipDuplicates }: { data: Partial<PrivacyNoticeVersion>[]; skipDuplicates?: boolean }) => {
        let count = 0;
        for (const row of data) {
          try {
            insertVersion(row);
            count += 1;
          } catch (error) {
            if (!skipDuplicates) return Promise.reject(error as Error);
          }
        }
        return Promise.resolve({ count });
      }),
      create: (({ data }: { data: Partial<PrivacyNoticeVersion> }) => {
        try {
          return Promise.resolve(insertVersion(data));
        } catch (error) {
          return Promise.reject(error as Error);
        }
      }),
    },
    privacyConsent: {
      findFirst: (({ where, orderBy, include }: { where: Row; orderBy?: Row; include?: Row }) => {
        const row = sortBy(consents.filter((consent) => matches(consent, where)), orderBy)[0];
        if (!row) return Promise.resolve(null);
        return Promise.resolve(include ? withNotice(row) : row);
      }),
      findMany: (({ where, orderBy }: { where: Row; orderBy?: Row[] }) =>
        Promise.resolve(sortBy(consents.filter((consent) => matches(consent, where)), orderBy).map(withNotice))
      ),
      create: (({ data }: { data: Partial<PrivacyConsent> }) => {
        // privacy_consents_one_app_consent_per_login: one app agreement per login and version.
        if (
          data.source === 'TENANT_APP' &&
          consents.some(
            (row) =>
              row.source === 'TENANT_APP' &&
              row.residentId === data.residentId &&
              row.noticeVersionId === data.noticeVersionId &&
              row.recordedById === data.recordedById,
          )
        ) {
          return Promise.reject(uniqueViolation());
        }
        const row = {
          id: nextId('consent'),
          recordedAt: new Date(Date.UTC(2026, 10, 2, 0, sequence)),
          recordedById: null,
          recordedByName: null,
          recordedByEmail: null,
          onboardingId: null,
          ...data,
        } as PrivacyConsent;
        consents.push(row);
        return Promise.resolve(row);
      }),
    },
    resident: { findFirst: (() => Promise.resolve({ id: 'resident-1' })), count: (() => Promise.resolve(1)) },
    lease: { findFirst: (() => Promise.resolve(null)) },
    unitOwnership: { findFirst: (() => Promise.resolve(null)) },
  };

  const prisma = {
    ...tx,
    $transaction: ((fn: (client: unknown) => Promise<unknown>) => fn(tx)),
  };

  return {
    organization,
    versions,
    consents,
    tx: tx as unknown as Prisma.TransactionClient,
    prisma: prisma as unknown as PrismaService,
    tenantPrisma: { client: tx, organizationId: organization.id } as unknown as TenantPrismaService,
    publishVersion(body: string, at?: Date) {
      const latest = sortBy(versions, { version: 'desc' })[0];
      return insertVersion({
        organizationId: organization.id,
        version: (latest?.version ?? 0) + 1,
        body,
        ...(at && { publishedAt: at }),
      });
    },
  };
}
