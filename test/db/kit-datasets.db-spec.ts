import { randomUUID } from 'node:crypto';

import { BillType, MorningBriefWriter, PropertyMode } from '@prisma/client';

import type { AiService } from '../../src/core/ai/ai.service';
import { PropertyScope } from '../../src/core/auth/property-scope';
import { permissionsOf } from '../../src/core/auth/permissions';
import { PrismaService } from '../../src/core/database/prisma.service';
import { withTenantContext } from '../../src/core/database/tenant-context';
import { MorningBriefGenerator, SCHEDULED_MODEL_TIMEOUT_MS } from '../../src/modules/morning-briefs/brief/morning-brief-generator.service';
import { readContent } from '../../src/modules/morning-briefs/brief/brief-content';
import { briefDue, localDay, settingsOrDefault } from '../../src/modules/morning-briefs/schedule/brief-schedule';
import { DATASET_IDS, type DatasetId } from '../../src/modules/kit/data/dataset-catalog';
import { KitDataService, type KitReadOutcome } from '../../src/modules/kit/data/kit-data.service';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Params a routed turn sends: none, and the filters that take each dataset's other branches. */
const PARAM_SETS: Record<string, unknown>[] = [
  {},
  { overdueOnly: true },
  { minDaysOverdue: 0 },
  { hasBalance: true },
  { status: 'active', withinDays: 30 },
];
const PARAMS_FOR: Partial<Record<DatasetId, Record<string, unknown>[]>> = {
  resident_account: [{ search: 'Maria Santos' }],
};

/** UTC midnight `days` from today, as the date columns store it. */
function dayOffset(days: number): Date {
  const today = new Date();
  return new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + days));
}

/**
 * Every dataset the router can choose, read for an admin against a real
 * Postgres as the app's own role under row-level security. A dataset that
 * errors here is one Kit would answer with "I couldn't load your records".
 * Then the morning brief and Ask Kit's attention answer read the same rows.
 */
describe('Kit datasets for an admin (Postgres)', () => {
  const prisma = new PrismaService();
  const kitData = new KitDataService(prisma, {} as AiService);
  const admin = permissionsOf('admin');
  let organizationId: string;

  beforeAll(async () => {
    const organization = await prisma.organization.create({
      data: { name: 'Kit datasets', slug: `kit-datasets-${randomUUID()}` },
    });
    organizationId = organization.id;
    const db = withTenantContext(prisma, organizationId);

    const type = await db.propertyType.create({ data: { organizationId, name: 'Apartment' } });
    const property = await db.property.create({
      data: {
        organizationId,
        propertyTypeId: type.id,
        name: 'Kit Datasets Residences',
        addressLine: '1 Test Street',
        city: 'Manila',
        mode: PropertyMode.RENTAL,
      },
    });
    const floor = await db.floor.create({ data: { organizationId, propertyId: property.id, level: 1 } });
    const [occupied] = await Promise.all([
      db.unit.create({ data: { organizationId, propertyId: property.id, floorId: floor.id, unitNo: '4B' } }),
      db.unit.create({ data: { organizationId, propertyId: property.id, floorId: floor.id, unitNo: '4C' } }),
    ]);
    const resident = await db.resident.create({
      data: { organizationId, firstName: 'Maria', lastName: 'Santos', contactNo: '09170000000' },
    });
    const lease = await db.lease.create({
      data: {
        organizationId,
        unitId: occupied.id,
        residentId: resident.id,
        startDate: dayOffset(-200),
        endDate: dayOffset(20),
        monthlyRent: 18000,
        dueDay: 5,
      },
    });
    await db.bill.create({
      data: {
        organizationId,
        residentId: resident.id,
        leaseId: lease.id,
        type: BillType.RENT,
        amount: 18000,
        dueDate: dayOffset(-12),
      },
    });
    await db.maintenanceRequest.create({
      data: {
        organizationId,
        residentId: resident.id,
        unitId: occupied.id,
        leaseId: lease.id,
        title: 'Leaking faucet',
        notes: 'Kitchen sink',
        createdAt: new Date(Date.now() - 5 * DAY_MS),
      },
    });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  const read = (dataset: DatasetId, params: Record<string, unknown>): Promise<KitReadOutcome> =>
    kitData.read({
      organizationId,
      instruction: `read ${dataset}`,
      history: [],
      limit: 25,
      propertyScope: PropertyScope.ALL,
      permissions: admin,
      plan: { topic: 'in_scope', shape: null, dataset, params },
    });

  it.each(DATASET_IDS)('reads %s without an error', async (dataset) => {
    for (const params of PARAMS_FOR[dataset] ?? PARAM_SETS) {
      const outcome = await read(dataset, params);
      // The reason is in the failure message, so a broken dataset says why.
      expect({ dataset, params, kind: outcome.kind, reason: 'reason' in outcome ? outcome.reason : undefined }).toEqual({
        dataset,
        params,
        kind: 'records',
        reason: undefined,
      });
    }
  });

  it("lists the same items in Ask Kit's urgent answer as on today's morning brief", async () => {
    const generator = new MorningBriefGenerator(prisma, {
      optionalObject: () => Promise.resolve(null),
    } as unknown as AiService);
    const now = new Date();
    const { clock } = briefDue(settingsOrDefault(null), now);
    const [brief] = await generator.syncBriefs(
      organizationId,
      { today: localDay(clock), now },
      { createMissing: true, modelTimeoutMs: SCHEDULED_MODEL_TIMEOUT_MS },
    );
    const outcome = await read('attention', {});
    if (outcome.kind !== 'records') throw new Error(`expected records, got ${outcome.kind}`);

    const content = readContent(brief.content);
    expect(brief.writer).toBe(MorningBriefWriter.TEMPLATE);
    expect(content.items.map((item) => item.kind)).toEqual(['overdue_bill', 'work_order', 'lease_ending']);
    expect(content.counts).toMatchObject({ vacantUnits: 1, totalUnits: 2 });
    expect(outcome.result.rows.map((row) => [row.item, row.why])).toEqual(
      content.items.map((item) => [item.title, item.why]),
    );
  });

  it("keeps one organization's briefs and settings from another", async () => {
    const other = await prisma.organization.create({
      data: { name: 'Other organization', slug: `kit-datasets-other-${randomUUID()}` },
    });
    await expect(
      withTenantContext(prisma, other.id).morningBrief.count({ where: { organizationId } }),
    ).resolves.toBe(0);
    await expect(
      withTenantContext(prisma, other.id).morningBriefSettings.create({
        data: { organizationId, enabled: false },
      }),
    ).rejects.toThrow();
  });

  it('refuses a send time that is not HH:mm', async () => {
    await expect(
      withTenantContext(prisma, organizationId).morningBriefSettings.create({
        data: { organizationId, sendTime: '25:00' },
      }),
    ).rejects.toThrow();
  });
});
