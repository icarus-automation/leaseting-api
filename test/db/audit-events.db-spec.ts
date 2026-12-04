import { randomUUID } from 'node:crypto';

import { INestApplication, ValidationPipe, VersioningType } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { AuditAction, AuditTargetType, Prisma } from '@prisma/client';
import type { NextFunction, Request, Response } from 'express';
import request from 'supertest';
import type { App } from 'supertest/types';

import { HttpExceptionFilter } from '../../src/common/filters/http-exception.filter';
import { ResponseInterceptor } from '../../src/common/interceptors/response.interceptors';
import { PropertyScope } from '../../src/core/auth/property-scope';
import { PropertyScopeService } from '../../src/core/auth/property-scope.service';
import { PrismaService } from '../../src/core/database/prisma.service';
import { runInTenantTransaction } from '../../src/core/database/tenant-context';
import { TenantPrismaService } from '../../src/core/database/tenant-prisma.service';
import { AuditEventsController } from '../../src/modules/audit-events/audit-events.controller';
import { AuditEventsService } from '../../src/modules/audit-events/audit-events.service';

interface EventSeed {
  key: string;
  action: AuditAction;
  targetType: AuditTargetType;
  label: string;
  actorName?: string;
  before?: Prisma.InputJsonObject;
  after?: Prisma.InputJsonObject;
}

interface AuditPage {
  data: { data: { id: string }[]; meta: { total: number } };
}

const SEEDS: EventSeed[] = [
  {
    key: 'hourlyRate',
    action: AuditAction.RATE_PLAN_EDITED,
    targetType: AuditTargetType.RATE_PLAN,
    label: 'Hourly',
    before: { name: 'Hourly', rates: { car: '10.00' } },
    after: { name: 'Hourly', rates: { car: '20.00' } },
  },
  {
    // "hourly" is only in the snapshot; "rate" matches the action.
    key: 'overnightSnapshot',
    action: AuditAction.RATE_PLAN_CREATED,
    targetType: AuditTargetType.RATE_PLAN,
    label: 'Overnight',
    after: { name: 'Overnight', billing: 'HOURLY after 6 PM' },
  },
  {
    key: 'dailyRate',
    action: AuditAction.RATE_PLAN_EDITED,
    targetType: AuditTargetType.RATE_PLAN,
    label: 'Daily',
    after: { name: 'Daily' },
  },
  {
    key: 'passWithRateNote',
    action: AuditAction.PARKING_PASS_ENDED,
    targetType: AuditTargetType.PARKING_PASS,
    label: 'ABC 123',
    after: { note: 'Hourly rate applied' },
  },
  {
    key: 'percentFee',
    action: AuditAction.CHARGE_ITEM_EDITED,
    targetType: AuditTargetType.CHARGE_ITEM,
    label: 'Late fee',
    after: { rate: '5%' },
  },
  {
    key: 'pesoFee',
    action: AuditAction.CHARGE_ITEM_EDITED,
    targetType: AuditTargetType.CHARGE_ITEM,
    label: 'Penalty',
    after: { rate: '50 pesos' },
  },
  {
    key: 'cardInSnapshot',
    action: AuditAction.PARKING_PASS_CARD_LINKED,
    targetType: AuditTargetType.PARKING_PASS,
    label: 'XYZ 789',
    after: { card: 'Card 0042' },
  },
  {
    key: 'carInLabel',
    action: AuditAction.PARKING_PASS_PLATE_CHANGED,
    targetType: AuditTargetType.PARKING_PASS,
    label: 'Car NBC 1234',
    actorName: 'Maria Santos',
  },
];

/**
 * The Audit Log list against a real Postgres, through the HTTP route. Mocked
 * Prisma specs only see the `where` object; Postgres is what rejected
 * `lower(jsonb)` in production.
 */
describe('GET /api/v1/audit-events (Postgres)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const ids = new Map<string, string>();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AuditEventsController],
      providers: [
        AuditEventsService,
        PrismaService,
        TenantPrismaService,
        { provide: PropertyScopeService, useValue: { resolve: () => Promise.resolve(PropertyScope.ALL) } },
        {
          provide: APP_PIPE,
          useValue: new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
        },
        { provide: APP_FILTER, useClass: HttpExceptionFilter },
        { provide: APP_INTERCEPTOR, useClass: ResponseInterceptor },
      ],
    }).compile();

    prisma = moduleRef.get(PrismaService);
    const organizationId = await seedOrganization(prisma, 'viewer', SEEDS, ids);
    // Same rows in a second organization, which no search may return.
    await seedOrganization(prisma, 'other', SEEDS, new Map());

    app = moduleRef.createNestApplication();
    app.use((req: Request & { session?: unknown }, _res: Response, next: NextFunction) => {
      req.session = { session: { activeOrganizationId: organizationId }, user: { id: randomUUID() } };
      next();
    });
    app.setGlobalPrefix('api');
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  async function list(path: string): Promise<{ keys: string[]; total: number }> {
    const response = await request(app.getHttpServer()).get(path);
    expect(response.status).toBe(200);
    const page = (response.body as AuditPage).data;
    const keyOf = new Map([...ids].map(([key, id]) => [id, key]));
    return { keys: page.data.map((event) => keyOf.get(event.id) ?? event.id), total: page.meta.total };
  }

  it('answers the production request that returned 500', async () => {
    const result = await list('/api/v1/audit-events?page=1&limit=20&area=settings&q=hourly%20rate');

    expect(result).toEqual({ keys: ['overnightSnapshot', 'hourlyRate'], total: 2 });
  });

  it('matches snapshot text outside the chosen area only when no area is set', async () => {
    const result = await list('/api/v1/audit-events?q=hourly%20rate');

    expect(result.keys).toEqual(['passWithRateNote', 'overnightSnapshot', 'hourlyRate']);
  });

  it('takes a percent sign in the search literally', async () => {
    const result = await list('/api/v1/audit-events?q=5%25');

    expect(result.keys).toEqual(['percentFee']);
  });

  it('keeps a short word off the snapshot', async () => {
    const result = await list('/api/v1/audit-events?q=car');

    expect(result.keys).toEqual(['carInLabel']);
  });

  it('finds the person who made the change without searching snapshots', async () => {
    const result = await list('/api/v1/audit-events?actor=santos');

    expect(result.keys).toEqual(['carInLabel']);
  });

  it('returns an empty page when nothing matches', async () => {
    const result = await list('/api/v1/audit-events?area=settings&q=nothing%20matches%20this');

    expect(result).toEqual({ keys: [], total: 0 });
  });
});

/** One organization with SEEDS, a minute apart in order, written under its RLS context. */
async function seedOrganization(
  prisma: PrismaService,
  name: string,
  seeds: EventSeed[],
  ids: Map<string, string>,
): Promise<string> {
  const organization = await prisma.organization.create({
    data: { name: `Audit search ${name}`, slug: `audit-search-${name}-${randomUUID()}` },
  });
  const start = Date.now() - seeds.length * 60_000;

  await runInTenantTransaction(prisma, organization.id, (tx) =>
    tx.auditEvent.createMany({
      data: seeds.map((seed, index) => {
        const id = randomUUID();
        ids.set(seed.key, id);
        return {
          id,
          organizationId: organization.id,
          action: seed.action,
          actorName: seed.actorName ?? 'Olive Owner',
          targetType: seed.targetType,
          targetId: randomUUID(),
          targetLabel: seed.label,
          before: seed.before ?? Prisma.DbNull,
          after: seed.after ?? Prisma.DbNull,
          createdAt: new Date(start + index * 60_000),
        };
      }),
    }),
  );
  return organization.id;
}
