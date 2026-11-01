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
jest.mock('../../../core/database/tenant-context', () => ({ withTenantContext: jest.fn(() => ({})) }));

const findDatasetMock = findDataset as jest.MockedFunction<typeof findDataset>;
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
  datasetError?: Error;
}) {
  const object = jest.fn(() =>
    options.planError ? Promise.reject(options.planError) : Promise.resolve(options.plan),
  );
  const isConfigured = jest.fn(() => options.configured ?? true);
  const ai = { isConfigured, object } as unknown as AiService;

  const run = jest.fn(() =>
    options.datasetError
      ? Promise.reject(options.datasetError)
      : Promise.resolve({ rows: options.rows ?? [], applied: ['test rows'] }),
  );

  findDatasetMock.mockImplementation((id) =>
    id === 'unpaid_bills' ? ({ id: 'unpaid_bills', title: 'Unpaid bills', run } as unknown as KitDataset) : null,
  );

  return { service: new KitDataService({} as PrismaService, ai), object, isConfigured, run };
}

afterEach(() => jest.clearAllMocks());

describe('KitDataService.read', () => {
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

  it('reports no_match when a named lookup finds nobody', async () => {
    const { service } = build({
      plan: { topic: 'in_scope', dataset: 'unpaid_bills', params: { search: 'Felix Angular' } },
      rows: [],
    });

    const outcome = await service.read(request);
    if (outcome.kind !== 'no_match') throw new Error(`expected no_match, got ${outcome.kind}`);
    expect(outcome.search).toBe('Felix Angular');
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

  it('reports no records needed when the router names a dataset that does not exist', async () => {
    const { service } = build({ plan: { topic: 'in_scope', dataset: 'invented', params: null } });
    expect((await service.read(request)).kind).toBe('no_records_needed');
  });

  it('reports unavailable — not "no records needed" — when the router call fails', async () => {
    const { service } = build({
      planError: new ServiceUnavailableException('Kit came back empty. Try rephrasing.'),
    });

    const outcome = await service.read(request);
    if (outcome.kind !== 'unavailable') throw new Error(`expected unavailable, got ${outcome.kind}`);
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

  it('reports unavailable, rather than guessing, when no router model is configured', async () => {
    const { service, object } = build({ configured: false });

    expect((await service.read(request)).kind).toBe('unavailable');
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
