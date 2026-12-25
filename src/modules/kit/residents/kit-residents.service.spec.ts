import { BadRequestException, ForbiddenException, HttpException } from '@nestjs/common';

import { PropertyScope } from '../../../core/auth/property-scope';
import { limitedTo, propertyScopeServiceFor } from '../../../core/auth/property-scope.fixture';
import { closeNameQueries } from '../../../core/database/close-names.fixture';
import { type Row, delegate } from '../../../core/database/in-memory-where.fixture';
import type { TenantPrismaService } from '../../../core/database/tenant-prisma.service';
import { KIT_MENTION_ERROR_CODES, KitResidentsService } from './kit-residents.service';
import { writeMention } from './resident-mention.util';

/**
 * The mention picker and the mention check, over two properties held in
 * memory. The fake client runs each query's `where`, so what a test gets back
 * is what Postgres would return for the same filter.
 */

const ORG = 'org-1';
const OTHER_ORG = 'org-2';
const BRICKSTONE = { id: 'property-brickstone', name: 'Brickstone Boarding House' };
const LAKEVIEW = { id: 'property-lakeview', name: 'Lakeview Residences' };

const longAgo = new Date('2020-01-01');
const movedOut = new Date('2021-06-30');
const nextYear = new Date('2098-01-01');
const later = new Date('2099-01-01');

const IDS = {
  brickstoneMaria: '5f0e8a52-3c1d-4b7a-9e21-6d4c8b0f1a23',
  lakeviewMaria: 'c3a9d7e1-8b42-4f6c-a0d5-2e7b9c1f4a86',
  joy: '7a1c3e5b-9d2f-4b6a-8c0e-1f3a5b7d9e24',
  formerPedro: '2b4d6f8a-1c3e-4a5b-9d7f-0e2c4a6b8d13',
  newcomer: 'e8f0a2c4-6b8d-4e1f-a3c5-7d9b1e3f5a68',
  foreignMaria: '4c6e8a0b-2d4f-4b6c-8e0a-3f5b7d9c1e25',
  formerAna: '9d1f3b5c-7e9a-4c2d-8f4b-6a8c0e2d4f17',
  upcomingBen: '1e3a5c7d-9f1b-4d3e-a5c7-8b0d2f4a6c39',
  terminatedRosa: '6f8b0d2e-4a6c-4e8f-b0d2-5c7e9a1b3d52',
} as const;

function lease(
  unitNo: string,
  property: { id: string; name: string },
  dates: { startDate?: Date; endDate?: Date; terminatedAt?: Date } = {},
): Row {
  return {
    startDate: dates.startDate ?? longAgo,
    endDate: dates.endDate ?? later,
    terminatedAt: dates.terminatedAt ?? null,
    unit: { unitNo, propertyId: property.id, property },
  };
}

function resident(
  id: string,
  firstName: string,
  lastName: string,
  leases: Row[],
  extra: Partial<Row> = {},
): Row {
  return {
    id,
    firstName,
    lastName,
    isArchived: false,
    organizationId: ORG,
    leases,
    ownerships: [],
    onboardings: [],
    ...extra,
  };
}

const residents: Row[] = [
  // Lived in 102 before Maria Santos, so a search for the unit finds both.
  resident(IDS.formerAna, 'Ana', 'Reyes', [lease('102', BRICKSTONE, { endDate: movedOut })]),
  resident(IDS.brickstoneMaria, 'Maria', 'Santos', [lease('102', BRICKSTONE)]),
  resident(IDS.lakeviewMaria, 'Maria', 'Santos', [lease('A1', LAKEVIEW)]),
  resident(IDS.joy, 'Joy', 'Mendoza', [lease('A2', LAKEVIEW)]),
  resident(IDS.formerPedro, 'Pedro', 'Santos', [lease('101', BRICKSTONE, { endDate: longAgo })], { isArchived: true }),
  resident(IDS.upcomingBen, 'Ben', 'Cruz', [lease('A3', LAKEVIEW, { startDate: nextYear })]),
  resident(IDS.terminatedRosa, 'Rosa', 'Diaz', [lease('A2', LAKEVIEW, { terminatedAt: movedOut })]),
  resident(IDS.newcomer, 'Cora', 'Lim', []),
  resident(IDS.foreignMaria, 'Maria', 'Santos', [lease('7', { id: 'property-elsewhere', name: 'Elsewhere' })], {
    organizationId: OTHER_ORG,
  }),
];

function serviceFor(scope: PropertyScope = PropertyScope.ALL): KitResidentsService {
  const names = () =>
    residents
      .filter((row) => row.organizationId === ORG)
      .map((row) => ({ id: row.id as string, name: `${String(row.firstName)} ${String(row.lastName)}`, email: null }));
  const tenantPrisma = {
    client: { ...closeNameQueries(names), resident: delegate(() => residents) },
    organizationId: ORG,
  };
  return new KitResidentsService(tenantPrisma as unknown as TenantPrismaService, propertyScopeServiceFor(scope));
}

const mention = (id: string, name = 'Maria Santos') => writeMention(name, id);

async function errorCode(work: Promise<unknown>): Promise<unknown> {
  try {
    await work;
  } catch (error) {
    if (error instanceof HttpException) return (error.getResponse() as { code?: string }).code;
    throw error;
  }
  throw new Error('expected the message to be rejected');
}

describe('KitResidentsService.searchMentionableResidents', () => {
  it('lists only active and upcoming tenants of this organization when nothing is typed', async () => {
    const found = await serviceFor().searchMentionableResidents('');

    expect(found.map((tenant) => tenant.id)).toEqual([
      IDS.brickstoneMaria,
      IDS.lakeviewMaria,
      IDS.joy,
      IDS.upcomingBen,
    ]);
    expect(found).toContainEqual({
      id: IDS.joy,
      name: 'Joy Mendoza',
      unitNo: 'A2',
      propertyName: 'Lakeview Residences',
      status: 'ACTIVE',
    });
    expect(found).toContainEqual({
      id: IDS.upcomingBen,
      name: 'Ben Cruz',
      unitNo: 'A3',
      propertyName: 'Lakeview Residences',
      status: 'UPCOMING',
    });
  });

  it('finds both same-name tenants, told apart by unit and property', async () => {
    const found = await serviceFor().searchMentionableResidents('maria santos');

    expect(found).toEqual([
      {
        id: IDS.brickstoneMaria,
        name: 'Maria Santos',
        unitNo: '102',
        propertyName: 'Brickstone Boarding House',
        status: 'ACTIVE',
      },
      { id: IDS.lakeviewMaria, name: 'Maria Santos', unitNo: 'A1', propertyName: 'Lakeview Residences', status: 'ACTIVE' },
    ]);
  });

  it('lists the current tenant of a unit first, then the former one, labeled', async () => {
    const found = await serviceFor().searchMentionableResidents('102');

    expect(found.map((tenant) => [tenant.name, tenant.unitNo, tenant.status])).toEqual([
      ['Maria Santos', '102', 'ACTIVE'],
      ['Ana Reyes', '102', 'FORMER'],
    ]);
  });

  it('counts a terminated lease as former, even before its end date', async () => {
    const found = await serviceFor().searchMentionableResidents('a2');

    expect(found.map((tenant) => [tenant.id, tenant.status])).toEqual([
      [IDS.joy, 'ACTIVE'],
      [IDS.terminatedRosa, 'FORMER'],
    ]);
  });

  it('finds a newcomer with no unit yet only by searching', async () => {
    const found = await serviceFor().searchMentionableResidents('cora');

    expect(found).toEqual([{ id: IDS.newcomer, name: 'Cora Lim', unitNo: null, propertyName: null, status: 'NONE' }]);
  });

  it('matches the start of a unit number', async () => {
    const found = await serviceFor().searchMentionableResidents('a1');
    expect(found.map((tenant) => tenant.id)).toEqual([IDS.lakeviewMaria]);
  });

  it('never offers an archived tenant or one from another organization', async () => {
    const found = await serviceFor().searchMentionableResidents('santos');
    expect(found.map((tenant) => tenant.id)).not.toContain(IDS.formerPedro);
    expect(found.map((tenant) => tenant.id)).not.toContain(IDS.foreignMaria);
  });

  it.each([
    ['a missing letter', 'mendza', [IDS.joy]],
    ['two letters swapped', 'reyse', [IDS.formerAna]],
    ['a typo in one of two words', 'joy mendosa', [IDS.joy]],
    ['a typo and a unit number', 'satnos 102', [IDS.brickstoneMaria]],
    ['a word that is close to no one', 'zzzzzz', []],
  ])('finds a tenant from %s', async (_, search, ids) => {
    const found = await serviceFor().searchMentionableResidents(search);
    expect(found.map((tenant) => tenant.id)).toEqual(ids);
  });

  it('never offers an archived, foreign or out-of-scope tenant for a misspelled name', async () => {
    const everywhere = await serviceFor().searchMentionableResidents('sntos');
    expect(everywhere.map((tenant) => tenant.id)).toEqual([IDS.brickstoneMaria, IDS.lakeviewMaria]);

    const limited = await serviceFor(limitedTo(BRICKSTONE.id)).searchMentionableResidents('sntos');
    expect(limited.map((tenant) => tenant.id)).toEqual([IDS.brickstoneMaria]);
  });

  it('keeps a property-limited member to their own properties', async () => {
    const service = serviceFor(limitedTo(BRICKSTONE.id));

    const everyone = await service.searchMentionableResidents(undefined);
    expect(everyone.map((tenant) => tenant.id)).toEqual([IDS.brickstoneMaria]);
    expect((await service.searchMentionableResidents('102')).map((tenant) => tenant.id)).toEqual([
      IDS.brickstoneMaria,
      IDS.formerAna,
    ]);
    expect(await service.searchMentionableResidents('Joy')).toEqual([]);
    expect(await service.searchMentionableResidents('A2')).toEqual([]);
  });
});

describe('KitResidentsService.prepareAsk', () => {
  it('passes a message with no mentions through untouched', async () => {
    const ask = await serviceFor().prepareAsk('Who owes me money?');
    expect(ask).toEqual({ content: 'Who owes me money?', text: 'Who owes me money?', residents: [] });
  });

  it('keeps the picked tenant by id and stores the name on record, whatever the request said', async () => {
    const content = `Create a notice of late payment for ${mention(IDS.lakeviewMaria, 'Joy Mendoza')}`;

    const ask = await serviceFor().prepareAsk(content, [IDS.lakeviewMaria]);

    expect(ask.content).toBe(`Create a notice of late payment for ${mention(IDS.lakeviewMaria)}`);
    expect(ask.text).toBe('Create a notice of late payment for Maria Santos');
    expect(ask.residents).toEqual([
      { id: IDS.lakeviewMaria, name: 'Maria Santos', unitNo: 'A1', propertyName: 'Lakeview Residences' },
    ]);
  });

  it('accepts a former tenant picked from a search', async () => {
    const content = `Statement for ${mention(IDS.formerAna, 'Ana Reyes')}`;

    const ask = await serviceFor().prepareAsk(content, [IDS.formerAna]);

    expect(ask.residents).toEqual([
      { id: IDS.formerAna, name: 'Ana Reyes', unitNo: '102', propertyName: 'Brickstone Boarding House' },
    ]);
  });

  it('keeps several picked tenants in the order they appear', async () => {
    const content = `Notices for ${mention(IDS.joy, 'Joy Mendoza')} and ${mention(IDS.brickstoneMaria)}`;

    const ask = await serviceFor().prepareAsk(content, [IDS.brickstoneMaria, IDS.joy]);

    expect(ask.residents.map((tenant) => tenant.id)).toEqual([IDS.joy, IDS.brickstoneMaria]);
  });

  it('rejects mention ids that are not the ones in the text', async () => {
    const content = `Notice for ${mention(IDS.brickstoneMaria)}`;
    const service = serviceFor();

    await expect(service.prepareAsk(content, [])).rejects.toBeInstanceOf(BadRequestException);
    expect(await errorCode(service.prepareAsk(content, [IDS.lakeviewMaria]))).toBe(KIT_MENTION_ERROR_CODES.mismatch);
    expect(await errorCode(service.prepareAsk('No tokens here', [IDS.joy]))).toBe(KIT_MENTION_ERROR_CODES.mismatch);
  });

  it('rejects a tenant outside a property-limited member’s properties', async () => {
    const work = serviceFor(limitedTo(BRICKSTONE.id)).prepareAsk(`Notice for ${mention(IDS.joy, 'Joy Mendoza')}`, [
      IDS.joy,
    ]);

    await expect(work).rejects.toBeInstanceOf(ForbiddenException);
    expect(
      await errorCode(
        serviceFor(limitedTo(BRICKSTONE.id)).prepareAsk(`Notice for ${mention(IDS.joy)}`, [IDS.joy]),
      ),
    ).toBe(KIT_MENTION_ERROR_CODES.outOfScope);
  });

  it('rejects the whole message when any one mention is out of scope', async () => {
    const content = `Notices for ${mention(IDS.brickstoneMaria)} and ${mention(IDS.lakeviewMaria)}`;
    const work = serviceFor(limitedTo(BRICKSTONE.id)).prepareAsk(content, [IDS.brickstoneMaria, IDS.lakeviewMaria]);
    await expect(work).rejects.toBeInstanceOf(ForbiddenException);
  });

  it.each([
    ['an archived tenant', IDS.formerPedro],
    ['a tenant of another organization', IDS.foreignMaria],
    ['an id that does not exist', '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'],
  ])('answers %s the same way as an out-of-scope one', async (_case, id) => {
    expect(await errorCode(serviceFor().prepareAsk(`Notice for ${mention(id)}`, [id]))).toBe(
      KIT_MENTION_ERROR_CODES.outOfScope,
    );
  });
});
