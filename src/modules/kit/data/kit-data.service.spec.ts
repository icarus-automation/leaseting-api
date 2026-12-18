import { ServiceUnavailableException } from '@nestjs/common';

import type { AiService } from '../../../core/ai/ai.service';
import { PropertyScope } from '../../../core/auth/property-scope';
import type { PrismaService } from '../../../core/database/prisma.service';
import { withTenantContext } from '../../../core/database/tenant-context';
import type { DataPlan } from './data-plan';
import { findDataset } from './dataset-catalog';
import { KitDataService } from './kit-data.service';
import type { DatasetRow, KitDataset } from './dataset.types';

jest.mock('./dataset-catalog', () => ({
  ...jest.requireActual<typeof import('./dataset-catalog')>('./dataset-catalog'),
  findDataset: jest.fn(),
}));
const residentFindMany = jest.fn();
const propertyFindMany = jest.fn();
const unitFindMany = jest.fn();
jest.mock('../../../core/database/tenant-context', () => ({
  withTenantContext: jest.fn(() => ({
    resident: { findMany: residentFindMany },
    property: { findMany: propertyFindMany },
    unit: { findMany: unitFindMany },
  })),
}));

const findDatasetMock = findDataset as jest.MockedFunction<typeof findDataset>;

interface CandidateRow {
  id: string;
  firstName: string;
  lastName: string;
  isArchived: boolean;
  leases: { startDate: Date; endDate: Date; terminatedAt: null; unit: { unitNo: string; property: { name: string } } }[];
  ownerships: never[];
}

const BRICKSTONE_MARIA_ID = '5f0e8a52-3c1d-4b7a-9e21-6d4c8b0f1a23';
const LAKEVIEW_MARIA_ID = 'c3a9d7e1-8b42-4f6c-a0d5-2e7b9c1f4a86';

function candidate(id: string, firstName: string, lastName: string, unitNo: string, propertyName: string): CandidateRow {
  return {
    id,
    firstName,
    lastName,
    isArchived: false,
    leases: [
      {
        startDate: new Date('2020-01-01'),
        endDate: new Date('2099-01-01'),
        terminatedAt: null,
        unit: { unitNo, property: { name: propertyName } },
      },
    ],
    ownerships: [],
  };
}

const brickstoneMaria = candidate(BRICKSTONE_MARIA_ID, 'Maria', 'Santos', '102', 'Brickstone Boarding House');
const lakeviewMaria = candidate(LAKEVIEW_MARIA_ID, 'Maria', 'Santos', 'A1', 'Lakeview Residences');
const LAKEVIEW_MARIA = {
  id: LAKEVIEW_MARIA_ID,
  name: 'Maria Santos',
  unitNo: 'A1',
  propertyName: 'Lakeview Residences',
};
const withTenantContextMock = jest.mocked(withTenantContext);

const request = {
  organizationId: 'org-1',
  instruction: 'who owes me money',
  history: [],
  limit: 25,
  propertyScope: PropertyScope.ALL,
};

function build(options: {
  plan?: DataPlan;
  planError?: Error;
  configured?: boolean;
  rows?: DatasetRow[];
  applied?: string[];
  datasetError?: Error;
  candidates?: CandidateRow[];
  properties?: { id: string; name: string; city: string | null }[];
}) {
  const object = jest.fn(() =>
    options.planError ? Promise.reject(options.planError) : Promise.resolve(options.plan),
  );
  const isConfigured = jest.fn(() => options.configured ?? true);
  const ai = { isConfigured, object } as unknown as AiService;

  const run = jest.fn(() =>
    options.datasetError
      ? Promise.reject(options.datasetError)
      : Promise.resolve({ rows: options.rows ?? [], applied: options.applied ?? ['test rows'] }),
  );

  const datasets: Record<string, KitDataset> = {
    unpaid_bills: { id: 'unpaid_bills', title: 'Unpaid bills', byResident: true, run } as unknown as KitDataset,
    resident_account: { id: 'resident_account', title: 'Account', byResident: true, run } as unknown as KitDataset,
    outstanding_balance: { id: 'outstanding_balance', title: 'Totals', byResident: false, run } as unknown as KitDataset,
  };
  findDatasetMock.mockImplementation((id) => (id ? (datasets[id] ?? null) : null));
  residentFindMany.mockResolvedValue(options.candidates ?? []);
  propertyFindMany.mockResolvedValue(options.properties ?? []);
  unitFindMany.mockResolvedValue([]);

  return { service: new KitDataService({} as PrismaService, ai), object, isConfigured, run };
}

afterEach(() => jest.clearAllMocks());

describe('KitDataService.read', () => {
  it.each(['parking_summary', 'parking_sessions', 'parking_pass_payments', 'parking_shifts'] as const)(
    'denies the %s dataset before querying without parking view',
    async (dataset) => {
      const { service, run } = build({});
      const plan: DataPlan = { topic: 'in_scope', dataset };

      const outcome = await service.read({ ...request, plan, permissions: ['kit:use'] });

      expect(outcome).toEqual({ kind: 'forbidden', dataset });
      expect(withTenantContextMock).not.toHaveBeenCalled();
      expect(run).not.toHaveBeenCalled();
    },
  );

  it('carries the document shape through, since it is what fixes the format', async () => {
    const { service } = build({
      plan: { topic: 'in_scope', shape: 'list', dataset: 'unpaid_bills', params: {} },
      rows: [{ residentName: 'J. Santos' }],
    });

    const outcome = await service.read(request);
    if (outcome.kind !== 'records') throw new Error(`expected records, got ${outcome.kind}`);
    expect(outcome.shape).toBe('list');
  });

  it('carries it on a turn that needed no records — a blank form is still a document', async () => {
    const { service } = build({ plan: { topic: 'in_scope', shape: 'letter', dataset: null } });

    const outcome = await service.read(request);
    if (outcome.kind !== 'no_records_needed') {
      throw new Error(`expected no_records_needed, got ${outcome.kind}`);
    }
    expect(outcome.shape).toBe('letter');
  });

  it('normalises an absent shape to null so callers have one empty case', async () => {
    const { service } = build({
      plan: { topic: 'in_scope', dataset: 'unpaid_bills', params: {} },
      rows: [{ residentName: 'J. Santos' }],
    });

    const outcome = await service.read(request);
    if (outcome.kind !== 'records') throw new Error(`expected records, got ${outcome.kind}`);
    expect(outcome.shape).toBeNull();
  });

  it('executes a supplied plan without routing the request again', async () => {
    const plan: DataPlan = {
      topic: 'in_scope',
      shape: 'list',
      dataset: 'unpaid_bills',
      params: { overdueOnly: true },
    };
    const { service, object, run } = build({
      plan: { topic: 'off_topic', dataset: null, params: null },
      rows: [{ residentName: 'J. Santos' }],
    });

    const outcome = await service.read({ ...request, plan });

    expect(object).not.toHaveBeenCalled();
    expect(run).toHaveBeenCalledWith(expect.anything(), { overdueOnly: true }, 26);
    expect(outcome.kind).toBe('records');
  });

  it('reports records when the router picks a dataset that returns rows', async () => {
    const { service } = build({
      plan: { topic: 'in_scope', dataset: 'unpaid_bills', params: {} },
      rows: [{ residentName: 'J. Santos' }],
    });

    const outcome = await service.read(request);
    if (outcome.kind !== 'records') throw new Error(`expected records, got ${outcome.kind}`);
    expect(outcome.result.rows).toHaveLength(1);
    expect(outcome.result.truncated).toBe(false);
  });

  it('still reports records when the query matched nothing — looking and finding none is a finding', async () => {
    const { service } = build({
      plan: { topic: 'in_scope', dataset: 'unpaid_bills', params: {} },
      rows: [],
    });

    const outcome = await service.read(request);
    if (outcome.kind !== 'records') throw new Error(`expected records, got ${outcome.kind}`);
    expect(outcome.result.rows).toEqual([]);
  });

  it('flags truncation by reading one row past the cap', async () => {
    const rows = Array.from({ length: 26 }, (_, index) => ({ n: index }));
    const { service, run } = build({
      plan: { topic: 'in_scope', dataset: 'unpaid_bills', params: {} },
      rows,
    });

    const outcome = await service.read(request);
    expect(run).toHaveBeenCalledWith(expect.anything(), {}, 26);
    if (outcome.kind !== 'records') throw new Error(`expected records, got ${outcome.kind}`);
    expect(outcome.result.rows).toHaveLength(25);
    expect(outcome.result.truncated).toBe(true);
  });

  it('reports no_match when a named lookup finds nobody, without reading the dataset', async () => {
    const { service, run } = build({
      plan: { topic: 'in_scope', dataset: 'unpaid_bills', params: { search: 'Felix Angular' } },
      candidates: [],
    });

    const outcome = await service.read(request);
    if (outcome.kind !== 'no_match') throw new Error(`expected no_match, got ${outcome.kind}`);
    expect(outcome.search).toBe('Felix Angular');
    expect(run).not.toHaveBeenCalled();
  });

  it('keeps an empty result as records when nothing was named', async () => {
    const { service } = build({
      plan: { topic: 'in_scope', dataset: 'unpaid_bills', params: { minDaysOverdue: 30 } },
      rows: [],
    });
    expect((await service.read(request)).kind).toBe('records');
  });

  it('ignores a blank search rather than treating it as a failed lookup', async () => {
    const { service } = build({
      plan: { topic: 'in_scope', dataset: 'unpaid_bills', params: { search: '   ' } },
      rows: [],
    });
    expect((await service.read(request)).kind).toBe('records');
  });

  it('refuses an off-topic request without touching the database', async () => {
    const { service, run } = build({ plan: { topic: 'off_topic', dataset: null, params: null } });

    expect((await service.read(request)).kind).toBe('off_topic');
    expect(run).not.toHaveBeenCalled();
  });

  it('reports no records needed when the request is in scope but needs no data', async () => {
    const { service } = build({ plan: { topic: 'in_scope', dataset: null, params: null } });
    expect((await service.read(request)).kind).toBe('no_records_needed');
  });

  it('reports unsupported, not a load failure, when a plan names a dataset Kit does not have', async () => {
    // The router's schema refuses such an id; a stored or hand-built plan can still carry one.
    const plan = { topic: 'in_scope', dataset: 'work_orders', params: null } as unknown as DataPlan;
    const { service } = build({ plan });
    expect(await service.read(request)).toEqual({ kind: 'unsupported', dataset: 'work_orders', shape: null });
  });

  it('reports unplanned — not a load failure — when the router call fails, since no query ran', async () => {
    const { service } = build({
      planError: new ServiceUnavailableException('Kit came back empty. Try rephrasing.'),
    });

    const outcome = await service.read(request);
    if (outcome.kind !== 'unplanned') throw new Error(`expected unplanned, got ${outcome.kind}`);
    expect(outcome.reason).toContain('came back empty');
  });

  it('reports unavailable when the dataset query itself fails', async () => {
    const { service } = build({
      plan: { topic: 'in_scope', dataset: 'unpaid_bills', params: {} },
      datasetError: new Error('connection terminated'),
    });

    const outcome = await service.read(request);
    if (outcome.kind !== 'unavailable') throw new Error(`expected unavailable, got ${outcome.kind}`);
    expect(outcome.reason).toContain('connection terminated');
  });

  it('reports unplanned, rather than guessing, when no router model is configured', async () => {
    const { service, object } = build({ configured: false });

    expect((await service.read(request)).kind).toBe('unplanned');
    expect(object).not.toHaveBeenCalled();
  });

  it('routes at temperature zero, so the same question is classified the same way twice', async () => {
    const { service, object } = build({ plan: { topic: 'in_scope', dataset: null, params: null } });
    await service.read(request);
    expect(object).toHaveBeenCalledWith(expect.objectContaining({ role: 'router', temperature: 0 }));
  });

  it('bills the router call to the organization that asked, never to a model-supplied id', async () => {
    const { service, object } = build({ plan: { topic: 'in_scope', dataset: null, params: null } });
    await service.read(request);
    expect(object).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'org-1' }));
  });

  it('runs the dataset through the requesting organization tenant context', async () => {
    const { service } = build({
      plan: { topic: 'in_scope', dataset: 'unpaid_bills', params: {} },
      rows: [],
    });

    await service.read({ ...request, organizationId: 'org-2' });

    expect(withTenantContextMock).toHaveBeenCalledWith(expect.anything(), 'org-2');
  });
});

describe('KitDataService tenant lookups', () => {
  const letterPlan = (params: Record<string, unknown>): DataPlan => ({
    topic: 'in_scope',
    shape: 'letter',
    dataset: 'unpaid_bills',
    params,
  });

  it('reads picked tenants by id and ignores the name and ids the router wrote', async () => {
    const { service, run } = build({ rows: [{ residentName: 'Maria Santos' }] });

    const outcome = await service.read({
      ...request,
      residents: [LAKEVIEW_MARIA],
      plan: letterPlan({
        search: 'Maria Santos',
        residentId: BRICKSTONE_MARIA_ID,
        residentIds: [BRICKSTONE_MARIA_ID],
        overdueOnly: true,
      }),
    });

    expect(residentFindMany).not.toHaveBeenCalled();
    expect(run).toHaveBeenCalledWith(expect.anything(), { overdueOnly: true, residentIds: [LAKEVIEW_MARIA_ID] }, 26);
    if (outcome.kind !== 'records') throw new Error(`expected records, got ${outcome.kind}`);
    expect(outcome.residents).toEqual([LAKEVIEW_MARIA]);
  });

  it('drops a tenant id the router made up when nobody was named', async () => {
    const { service, run } = build({});

    await service.read({ ...request, plan: letterPlan({ residentIds: [BRICKSTONE_MARIA_ID], minDaysOverdue: 0 }) });

    expect(run).toHaveBeenCalledWith(expect.anything(), { minDaysOverdue: 0 }, 26);
  });

  it('turns a typed name with one match into that tenant’s id', async () => {
    const { service, run } = build({ candidates: [lakeviewMaria] });

    const outcome = await service.read({ ...request, plan: letterPlan({ search: 'maria santos' }) });

    expect(run).toHaveBeenCalledWith(expect.anything(), { residentIds: [LAKEVIEW_MARIA_ID] }, 26);
    if (outcome.kind !== 'records') throw new Error(`expected records, got ${outcome.kind}`);
    expect(outcome.residents).toEqual([LAKEVIEW_MARIA]);
  });

  it('looks the name up within the asker’s organization and property limits', async () => {
    const { service } = build({ candidates: [lakeviewMaria] });
    const propertyScope = PropertyScope.forMember('member', ['property-lakeview']);

    await service.read({ ...request, organizationId: 'org-7', propertyScope, plan: letterPlan({ search: 'Maria' }) });

    expect(withTenantContextMock).toHaveBeenCalledWith(expect.anything(), 'org-7');
    const [[{ where }]] = residentFindMany.mock.calls as [[{ where: unknown }]];
    expect(where).toEqual(propertyScope.residentWhere(expect.objectContaining({ organizationId: 'org-7' }) as never));
  });

  it('asks which one when two tenants share the typed name, and reads nothing', async () => {
    const { service, run } = build({ candidates: [brickstoneMaria, lakeviewMaria] });

    const outcome = await service.read({ ...request, plan: letterPlan({ search: 'Maria Santos' }) });

    expect(run).not.toHaveBeenCalled();
    if (outcome.kind !== 'ambiguous') throw new Error(`expected ambiguous, got ${outcome.kind}`);
    expect(outcome.search).toBe('Maria Santos');
    expect(outcome.candidates.map((tenant) => `${tenant.name} ${tenant.unitNo}`)).toEqual([
      'Maria Santos 102',
      'Maria Santos A1',
    ]);
  });

  it('asks about a same-name pair on a plain question too, not only for letters', async () => {
    const { service } = build({ candidates: [brickstoneMaria, lakeviewMaria] });

    const outcome = await service.read({
      ...request,
      plan: { topic: 'in_scope', shape: null, dataset: 'resident_account', params: { search: 'Maria Santos' } },
    });

    expect(outcome.kind).toBe('ambiguous');
  });

  it('settles a same-name pair with the tenant mentioned earlier in the conversation', async () => {
    const { service, run } = build({ candidates: [brickstoneMaria, lakeviewMaria] });

    await service.read({
      ...request,
      recentResidentIds: [LAKEVIEW_MARIA_ID],
      plan: letterPlan({ search: 'Maria Santos' }),
    });

    expect(run).toHaveBeenCalledWith(expect.anything(), { residentIds: [LAKEVIEW_MARIA_ID] }, 26);
  });

  it('leaves a dataset with no tenants in it unnarrowed', async () => {
    const { service, run } = build({});

    const outcome = await service.read({
      ...request,
      residents: [LAKEVIEW_MARIA],
      plan: { topic: 'in_scope', shape: null, dataset: 'outstanding_balance', params: {} },
    });

    expect(run).toHaveBeenCalledWith(expect.anything(), {}, 26);
    if (outcome.kind !== 'records') throw new Error(`expected records, got ${outcome.kind}`);
    expect(outcome.residents).toEqual([]);
  });

  it('reports unavailable when the tenant lookup itself fails', async () => {
    const { service, run } = build({});
    residentFindMany.mockRejectedValueOnce(new Error('connection terminated'));

    const outcome = await service.read({ ...request, plan: letterPlan({ search: 'Maria Santos' }) });

    expect(outcome.kind).toBe('unavailable');
    expect(run).not.toHaveBeenCalled();
  });
});

describe('KitDataService property names', () => {
  const LAKEVIEW = { id: 'property-lakeview', name: 'Lakeview Residences', city: 'Cebu City' };
  const LAKESIDE = { id: 'property-lakeside', name: 'Lakeside Homes', city: 'Taguig' };
  const unpaidAt = (params: Record<string, unknown>): DataPlan => ({
    topic: 'in_scope',
    shape: null,
    dataset: 'unpaid_bills',
    params,
  });

  it('narrows a dataset to the property the user named, by id, and names it in the filters', async () => {
    const { service, run } = build({ properties: [LAKEVIEW, LAKESIDE], applied: ['one property', 'overdue only'] });

    const outcome = await service.read({ ...request, plan: unpaidAt({ property: 'lakeview', overdueOnly: true }) });

    expect(run).toHaveBeenCalledWith(expect.anything(), { overdueOnly: true, propertyId: LAKEVIEW.id }, 26);
    if (outcome.kind !== 'records') throw new Error(`expected records, got ${outcome.kind}`);
    expect(outcome.result.applied).toEqual(['Lakeview Residences', 'overdue only']);
  });

  it('looks the name up only among the properties the asker may see', async () => {
    const { service } = build({ properties: [LAKEVIEW] });
    const propertyScope = PropertyScope.forMember('member', [LAKEVIEW.id]);

    await service.read({ ...request, organizationId: 'org-3', propertyScope, plan: unpaidAt({ property: 'Lakeview' }) });

    const [[{ where }]] = propertyFindMany.mock.calls as [[{ where: unknown }]];
    expect(where).toEqual(propertyScope.propertyWhere({ organizationId: 'org-3' }));
  });

  it('asks which property instead of reading when the name fits several', async () => {
    const { service, run } = build({ properties: [LAKEVIEW, LAKESIDE] });

    const outcome = await service.read({ ...request, plan: unpaidAt({ property: 'Lake' }) });

    expect(outcome).toEqual({
      kind: 'property',
      match: { kind: 'ambiguous', search: 'Lake', candidates: [LAKEVIEW, LAKESIDE] },
    });
    expect(run).not.toHaveBeenCalled();
  });

  it('says the name matches none, with the properties there are, and reads nothing', async () => {
    const { service, run } = build({ properties: [LAKEVIEW] });

    const outcome = await service.read({ ...request, plan: unpaidAt({ property: 'Sunrise' }) });

    expect(outcome).toEqual({ kind: 'property', match: { kind: 'no_match', search: 'Sunrise', known: ['Lakeview Residences'] } });
    expect(run).not.toHaveBeenCalled();
  });

  it('never passes on a property, unit or tenant id the router or model wrote', async () => {
    const { service, run } = build({});

    await service.read({
      ...request,
      plan: unpaidAt({ propertyId: LAKEVIEW.id, unitId: 'unit-1', unitIds: ['unit-2'], residentId: 'r-1', minDaysOverdue: 0 }),
    });

    expect(propertyFindMany).not.toHaveBeenCalled();
    expect(run).toHaveBeenCalledWith(expect.anything(), { minDaysOverdue: 0 }, 26);
  });

  it('reports unavailable, naming the dataset, when the property lookup fails', async () => {
    const { service, run } = build({});
    propertyFindMany.mockRejectedValueOnce(new Error('connection terminated'));

    const outcome = await service.read({ ...request, plan: unpaidAt({ property: 'Lakeview' }) });

    expect(outcome).toEqual({ kind: 'unavailable', reason: 'connection terminated', dataset: 'Unpaid bills' });
    expect(run).not.toHaveBeenCalled();
  });
});

describe('KitDataService find and unit history', () => {
  const lookup = { organizationId: 'org-1', propertyScope: PropertyScope.ALL };

  it('runs the search in the asker’s organization', async () => {
    const { service } = build({});

    const outcome = await service.find({ ...lookup, organizationId: 'org-9' }, { query: 'Zed' });

    expect(withTenantContextMock).toHaveBeenCalledWith(expect.anything(), 'org-9');
    expect(outcome).toMatchObject({ kind: 'found', query: 'Zed', results: [] });
  });

  it('reports a search that errored as unavailable, not as nothing found', async () => {
    const { service } = build({});
    residentFindMany.mockRejectedValueOnce(new Error('timeout'));

    await expect(service.find(lookup, { query: 'Juan' })).resolves.toEqual({ kind: 'unavailable', reason: 'timeout' });
  });

  it('reports a unit history that errored as unavailable', async () => {
    const { service } = build({});
    unitFindMany.mockRejectedValueOnce(new Error('timeout'));

    await expect(service.unitHistory(lookup, { unit: '204' }, 25)).resolves.toEqual({ kind: 'unavailable', reason: 'timeout' });
  });

  it('says when no unit has the number', async () => {
    const { service } = build({});

    await expect(service.unitHistory(lookup, { unit: 'Unit 9Z' }, 25)).resolves.toEqual({
      kind: 'no_unit',
      unitNo: '9Z',
      property: null,
    });
  });
});
