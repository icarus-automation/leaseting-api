import { PropertyScope } from '../../../core/auth/property-scope';
import { type NamedResident, findResidentsNamed } from '../residents/resident-lookup';
import type { DatasetContext } from './dataset.types';
import {
  FIND_LIMIT,
  type PropertyOption,
  cleanUnitNo,
  findRecords,
  findUnitsNumbered,
  matchProperty,
  pickProperty,
  unitHistory,
} from './kit-lookup';
import { leasesDataset } from './leases.dataset';
import { propertiesDataset } from './properties.dataset';
import { residentsDataset } from './residents.dataset';
import { unitsDataset } from './units.dataset';

jest.mock('../residents/resident-lookup', () => ({
  ...jest.requireActual<typeof import('../residents/resident-lookup')>('../residents/resident-lookup'),
  findResidentsNamed: jest.fn(),
}));

const findResidentsNamedMock = jest.mocked(findResidentsNamed);

const SUNRISE: PropertyOption = { id: 'property-sunrise', name: 'Sunrise Residences', city: 'Makati' };
const PALM: PropertyOption = { id: 'property-palm', name: 'Palm Court', city: 'Cebu City' };
const SUNRISE_TOWER: PropertyOption = { id: 'property-tower', name: 'Sunrise Tower', city: 'Pasig' };

interface UnitRow {
  id: string;
  unitNo: string;
  propertyId: string;
  isArchived: boolean;
  property: { name: string };
}

function unitRow(id: string, unitNo: string, property: PropertyOption, isArchived = false): UnitRow {
  return { id, unitNo, propertyId: property.id, isArchived, property: { name: property.name } };
}

function resident(id: string, name: string, unitNo: string, propertyName: string): NamedResident {
  return { id, name, unitNo, propertyName, isArchived: false };
}

/**
 * A dataset context over a fake client: properties as listed, and units
 * matched exactly or partly. The where clauses it was asked with are kept.
 */
function contextWith(
  options: {
    properties?: PropertyOption[];
    exactUnits?: UnitRow[];
    partialUnits?: UnitRow[];
    propertyScope?: PropertyScope;
  } = {},
) {
  const property = { findMany: jest.fn().mockResolvedValue(options.properties ?? [SUNRISE, PALM]) };
  const unit = {
    findMany: jest.fn((args: { where: unknown }) =>
      Promise.resolve(JSON.stringify(args.where).includes('"equals"') ? (options.exactUnits ?? []) : (options.partialUnits ?? [])),
    ),
  };
  const context = {
    client: { property, unit },
    organizationId: 'org-1',
    propertyScope: options.propertyScope ?? PropertyScope.ALL,
  } as unknown as DatasetContext;
  return { context, property, unit };
}

const residentsRun = jest.spyOn(residentsDataset, 'run');
const unitsRun = jest.spyOn(unitsDataset, 'run');
const propertiesRun = jest.spyOn(propertiesDataset, 'run');
const leasesRun = jest.spyOn(leasesDataset, 'run');

beforeEach(() => {
  jest.clearAllMocks();
  findResidentsNamedMock.mockResolvedValue([]);
  residentsRun.mockResolvedValue({ rows: [{ residentName: 'Tenant' }], applied: ['tenants'] });
  unitsRun.mockResolvedValue({ rows: [{ unitNo: '101' }], applied: ['units'] });
  propertiesRun.mockResolvedValue({ rows: [{ name: 'Sunrise Residences' }], applied: ['properties'] });
  leasesRun.mockResolvedValue({ rows: [], applied: ['leases'] });
});

afterAll(() => jest.restoreAllMocks());

describe('pickProperty', () => {
  const properties = [SUNRISE, PALM, SUNRISE_TOWER];

  it('takes the property named exactly, ignoring case and punctuation', () => {
    expect(pickProperty(properties, 'sunrise residences')).toEqual({ kind: 'found', property: SUNRISE });
    expect(pickProperty(properties, 'Palm Court.')).toEqual({ kind: 'found', property: PALM });
  });

  it('takes the one property whose name and city hold every word typed', () => {
    expect(pickProperty(properties, 'palm')).toEqual({ kind: 'found', property: PALM });
    expect(pickProperty(properties, 'Sunrise Pasig')).toEqual({ kind: 'found', property: SUNRISE_TOWER });
  });

  it('asks instead of guessing when several properties fit', () => {
    expect(pickProperty(properties, 'Sunrise')).toEqual({
      kind: 'ambiguous',
      search: 'Sunrise',
      candidates: [SUNRISE, SUNRISE_TOWER],
    });
  });

  it('names the properties there are when none fits', () => {
    expect(pickProperty(properties, 'Lakeview')).toEqual({
      kind: 'no_match',
      search: 'Lakeview',
      known: ['Sunrise Residences', 'Palm Court', 'Sunrise Tower'],
    });
  });
});

describe('cleanUnitNo', () => {
  it.each([
    ['unit 4B', '4B'],
    ['Unit #101', '101'],
    ['#101', '101'],
    ['Room 12?', '12'],
    ['rm. 3', '3'],
    ['kwarto 5', '5'],
    ['A-12', 'A-12'],
    ['204', '204'],
  ])('reads %p as unit %p', (typed, unitNo) => {
    expect(cleanUnitNo(typed)).toBe(unitNo);
  });
});

describe('matchProperty', () => {
  it('matches only among the properties the asker may see', async () => {
    const propertyScope = PropertyScope.forMember('manager', [PALM.id]);
    const { context, property } = contextWith({ properties: [PALM], propertyScope });

    await expect(matchProperty(context, 'Palm')).resolves.toEqual({ kind: 'found', property: PALM });

    const [[args]] = property.findMany.mock.calls as [[{ where: unknown }]];
    expect(args.where).toEqual(propertyScope.propertyWhere({ organizationId: 'org-1' }));
  });
});

describe('findUnitsNumbered', () => {
  it('takes the exact number first, within the asker’s properties', async () => {
    const propertyScope = PropertyScope.forMember('manager', [SUNRISE.id]);
    const { context, unit } = contextWith({ exactUnits: [unitRow('u1', '101', SUNRISE)], propertyScope });

    const search = await findUnitsNumbered(context, '101');

    expect(search).toEqual({
      units: [{ id: 'u1', unitNo: '101', propertyId: SUNRISE.id, propertyName: SUNRISE.name, isArchived: false }],
      exact: true,
    });
    expect(unit.findMany).toHaveBeenCalledTimes(1);
    const [[args]] = unit.findMany.mock.calls as [[{ where: unknown }]];
    expect(args.where).toEqual(
      propertyScope.unitWhere({ organizationId: 'org-1', unitNo: { equals: '101', mode: 'insensitive' } }),
    );
  });

  it('falls back to numbers that contain it, and says they are not exact', async () => {
    const { context } = contextWith({ partialUnits: [unitRow('u2', '101-A', SUNRISE)] });

    const search = await findUnitsNumbered(context, '101');

    expect(search.exact).toBe(false);
    expect(search.units.map((unit) => unit.unitNo)).toEqual(['101-A']);
  });

  it('does not widen a one-character number, which would match nearly every unit', async () => {
    const { context, unit } = contextWith({ partialUnits: [unitRow('u3', '1A', SUNRISE)] });

    await expect(findUnitsNumbered(context, '1')).resolves.toEqual({ units: [], exact: true });
    expect(unit.findMany).toHaveBeenCalledTimes(1);
  });

  it('narrows to one property when given', async () => {
    const { context, unit } = contextWith({ exactUnits: [] });

    await findUnitsNumbered(context, '4B', PALM.id);

    const [[args]] = unit.findMany.mock.calls as [[{ where: { propertyId?: string } }]];
    expect(args.where.propertyId).toBe(PALM.id);
  });
});

describe('findRecords', () => {
  it('finds a tenant by name, current or former, through the tenants dataset', async () => {
    const { context } = contextWith({ properties: [SUNRISE] });
    findResidentsNamedMock.mockResolvedValue([resident('r1', 'Juan Dela Cruz', '204', 'Sunrise Residences')]);

    const outcome = await findRecords(context, { query: 'Juan Dela Cruz' });

    expect(findResidentsNamedMock).toHaveBeenCalledWith(context, 'Juan Dela Cruz');
    expect(residentsRun).toHaveBeenCalledWith(context, { scope: 'all', residentIds: ['r1'], propertyId: undefined }, FIND_LIMIT);
    expect(unitsRun).not.toHaveBeenCalled();
    if (outcome.kind !== 'found') throw new Error(`expected found, got ${outcome.kind}`);
    expect(outcome.results.map((result) => result.dataset.id)).toEqual(['residents']);
    expect(outcome.notes).toEqual([]);
  });

  it('finds a unit by number through the units dataset', async () => {
    const { context } = contextWith({ exactUnits: [unitRow('u1', '101', SUNRISE)] });

    const outcome = await findRecords(context, { query: 'unit 101' });

    expect(findResidentsNamedMock).toHaveBeenCalledWith(context, 'unit 101');
    expect(unitsRun).toHaveBeenCalledWith(context, { scope: 'all', unitIds: ['u1'] }, FIND_LIMIT);
    if (outcome.kind !== 'found') throw new Error(`expected found, got ${outcome.kind}`);
    expect(outcome.results.map((result) => result.dataset.id)).toEqual(['units']);
  });

  it('searches no names for a bare unit number', async () => {
    const { context } = contextWith({ exactUnits: [unitRow('u1', '101', SUNRISE)] });

    await findRecords(context, { query: '101' });

    expect(findResidentsNamedMock).not.toHaveBeenCalled();
  });

  it('tells Kit to ask which property when the unit number is in several', async () => {
    const { context } = contextWith({ exactUnits: [unitRow('u1', '101', SUNRISE), unitRow('u2', '101', PALM)] });

    const outcome = await findRecords(context, { query: '101' });

    if (outcome.kind !== 'found') throw new Error(`expected found, got ${outcome.kind}`);
    expect(outcome.notes).toEqual([
      'Unit 101 exists at Sunrise Residences, Palm Court. Unless the user already said which property, ask which one before answering about it.',
    ]);
  });

  it('says when no unit has the number exactly', async () => {
    const { context } = contextWith({ partialUnits: [unitRow('u1', '101-A', SUNRISE)] });

    const outcome = await findRecords(context, { query: '101' });

    if (outcome.kind !== 'found') throw new Error(`expected found, got ${outcome.kind}`);
    expect(outcome.notes).toContain('No unit is numbered exactly "101"; these unit numbers contain it.');
  });

  it('finds a property by name', async () => {
    const { context } = contextWith({ properties: [SUNRISE, PALM] });

    const outcome = await findRecords(context, { query: 'Palm Court' });

    expect(propertiesRun).toHaveBeenCalledWith(context, { scope: 'all', propertyId: PALM.id }, FIND_LIMIT);
    if (outcome.kind !== 'found') throw new Error(`expected found, got ${outcome.kind}`);
    expect(outcome.results.map((result) => result.dataset.id)).toEqual(['properties']);
  });

  it('lists the properties a name fits when it fits several, for Kit to ask', async () => {
    const { context } = contextWith({ properties: [SUNRISE, SUNRISE_TOWER] });

    const outcome = await findRecords(context, { query: 'Sunrise' });

    if (outcome.kind !== 'found') throw new Error(`expected found, got ${outcome.kind}`);
    expect(outcome.properties).toEqual([SUNRISE, SUNRISE_TOWER]);
    expect(outcome.notes).toEqual(['Several properties match "Sunrise". If the user means a property, ask which one.']);
    expect(propertiesRun).not.toHaveBeenCalled();
  });

  it('tells Kit to ask when two tenants share the name', async () => {
    const { context } = contextWith({ properties: [] });
    findResidentsNamedMock.mockResolvedValue([
      resident('r1', 'Maria Santos', '102', 'Brickstone'),
      resident('r2', 'Maria Santos', 'A1', 'Lakeview'),
    ]);

    const outcome = await findRecords(context, { query: 'Maria Santos' });

    expect(residentsRun).toHaveBeenCalledWith(context, expect.objectContaining({ residentIds: ['r1', 'r2'] }), FIND_LIMIT);
    if (outcome.kind !== 'found') throw new Error(`expected found, got ${outcome.kind}`);
    expect(outcome.notes[0]).toMatch(/^2 tenants are named "Maria Santos"\. Before saying anything about one of them, ask which one/);
  });

  it('marks the tenants as cut when more match than it shows', async () => {
    const { context } = contextWith({ properties: [] });
    findResidentsNamedMock.mockResolvedValue(
      Array.from({ length: FIND_LIMIT + 2 }, (_, index) => resident(`r${index}`, `Ana ${index}`, `${index}`, 'Sunrise')),
    );

    const outcome = await findRecords(context, { query: 'Ana' });

    const [, params] = residentsRun.mock.calls[0] as unknown as [unknown, { residentIds: string[] }];
    expect(params.residentIds).toHaveLength(FIND_LIMIT);
    if (outcome.kind !== 'found') throw new Error(`expected found, got ${outcome.kind}`);
    expect(outcome.results[0]?.truncated).toBe(true);
  });

  it('narrows tenants and units to the property named, and searches no property names', async () => {
    const { context, unit } = contextWith({ properties: [SUNRISE, PALM], exactUnits: [unitRow('u1', '4B', PALM)] });
    findResidentsNamedMock.mockResolvedValue([resident('r1', 'Ben Reyes', '4B', 'Palm Court')]);

    await findRecords(context, { query: 'Ben', property: 'Palm' });
    await findRecords(context, { query: '4B', property: 'Palm' });

    expect(residentsRun).toHaveBeenCalledWith(context, { scope: 'all', residentIds: ['r1'], propertyId: PALM.id }, FIND_LIMIT);
    const [[args]] = unit.findMany.mock.calls as [[{ where: { propertyId?: string } }]];
    expect(args.where.propertyId).toBe(PALM.id);
    expect(propertiesRun).not.toHaveBeenCalled();
  });

  it('asks about the property instead of searching when the one named is unclear', async () => {
    const { context } = contextWith({ properties: [SUNRISE, SUNRISE_TOWER] });

    const outcome = await findRecords(context, { query: '101', property: 'Sunrise' });

    expect(outcome).toEqual({
      kind: 'property',
      match: { kind: 'ambiguous', search: 'Sunrise', candidates: [SUNRISE, SUNRISE_TOWER] },
    });
    expect(unitsRun).not.toHaveBeenCalled();
  });

  it('says plainly when nothing matches', async () => {
    const { context } = contextWith({ properties: [SUNRISE] });

    const outcome = await findRecords(context, { query: 'Zed Zamora' });

    expect(outcome).toEqual({
      kind: 'found',
      query: 'Zed Zamora',
      results: [],
      properties: [],
      notes: ['Nothing matches "Zed Zamora" among their tenants (current or former), units or properties.'],
    });
  });
});

describe('unitHistory', () => {
  it('reads every lease on the unit, current and past, newest first, and says which unit', async () => {
    const { context } = contextWith({ exactUnits: [unitRow('u1', '204', SUNRISE)] });
    leasesRun.mockResolvedValue({
      rows: [{ residentName: 'Ana Cruz', status: 'Active' }, { residentName: 'Jose Rizal', status: 'Terminated' }],
      applied: ['every lease status', 'one unit, newest lease first'],
    });

    const outcome = await unitHistory(context, { unit: 'Unit 204' }, 25);

    expect(leasesRun).toHaveBeenCalledWith(context, { status: 'all', unitId: 'u1' }, 26);
    if (outcome.kind !== 'records') throw new Error(`expected records, got ${outcome.kind}`);
    expect(outcome.unit).toMatchObject({ unitNo: '204', propertyName: 'Sunrise Residences' });
    expect(outcome.result.rows).toHaveLength(2);
    expect(outcome.result.truncated).toBe(false);
    expect(outcome.result.applied).toEqual(['every lease status', 'one unit, newest lease first', 'Unit 204 at Sunrise Residences']);
  });

  it('cuts at the limit and says so', async () => {
    const { context } = contextWith({ exactUnits: [unitRow('u1', '204', SUNRISE)] });
    leasesRun.mockResolvedValue({ rows: [{ id: 1 }, { id: 2 }, { id: 3 }], applied: [] });

    const outcome = await unitHistory(context, { unit: '204' }, 2);

    if (outcome.kind !== 'records') throw new Error(`expected records, got ${outcome.kind}`);
    expect(outcome.result.rows).toHaveLength(2);
    expect(outcome.result.truncated).toBe(true);
  });

  it('asks which property when the number is in several, and reads no leases', async () => {
    const { context } = contextWith({ exactUnits: [unitRow('u1', '101', SUNRISE), unitRow('u2', '101', PALM)] });

    const outcome = await unitHistory(context, { unit: '101' }, 25);

    expect(outcome.kind).toBe('ambiguous_unit');
    expect(leasesRun).not.toHaveBeenCalled();
  });

  it('settles a shared number with the property named', async () => {
    const { context, unit } = contextWith({ properties: [SUNRISE, PALM], exactUnits: [unitRow('u2', '101', PALM)] });

    const outcome = await unitHistory(context, { unit: '101', property: 'palm court' }, 25);

    const [[args]] = unit.findMany.mock.calls as [[{ where: { propertyId?: string } }]];
    expect(args.where.propertyId).toBe(PALM.id);
    expect(outcome.kind).toBe('records');
  });

  it('says when no unit has the number, naming the property it looked in', async () => {
    const { context } = contextWith({ properties: [SUNRISE], exactUnits: [] });

    await expect(unitHistory(context, { unit: '9Z', property: 'Sunrise' }, 25)).resolves.toEqual({
      kind: 'no_unit',
      unitNo: '9Z',
      property: 'Sunrise Residences',
    });
  });

  it('asks about the property when the one named matches none', async () => {
    const { context } = contextWith({ properties: [SUNRISE] });

    const outcome = await unitHistory(context, { unit: '101', property: 'Lakeview' }, 25);

    expect(outcome).toEqual({
      kind: 'property',
      match: { kind: 'no_match', search: 'Lakeview', known: ['Sunrise Residences'] },
    });
  });
});
