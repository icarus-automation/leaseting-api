import { permissionsOf } from '../../../core/auth/permissions';
import { dataPlanSchema, planPrompt } from './data-plan';
import { DATASET_IDS, allDatasets, canReadDataset, catalogPrompt, findDataset } from './dataset-catalog';
import { ONE_PROPERTY_PHRASE } from './kit-lookup';

/**
 * The router may only name a dataset Kit can read. A dataset it can choose but
 * Kit has no handler for is the failure behind "I couldn't load records" on a
 * normal question, so these checks fail the build instead of a chat turn.
 * test/db/kit-datasets.db-spec.ts runs every one of them against Postgres.
 */
describe('dataset catalog', () => {
  it('lists exactly the datasets that have a handler, in catalog order', () => {
    expect(allDatasets().map((dataset) => dataset.id)).toEqual([...DATASET_IDS]);
  });

  it.each(DATASET_IDS)('lets the router choose %s, and has a handler for it', (id) => {
    expect(dataPlanSchema.parse({ topic: 'in_scope', dataset: id }).dataset).toBe(id);
    const dataset = findDataset(id);
    expect(dataset?.id).toBe(id);
    expect(typeof dataset?.run).toBe('function');
  });

  it.each(['tenants', 'work_orders', 'maintenance_requests', 'audit_log', 'Unpaid Bills'])(
    'reads a dataset the router may not choose (%s) as none, never as a lookup to attempt',
    (id) => {
      expect(dataPlanSchema.parse({ topic: 'in_scope', dataset: id }).dataset).toBeNull();
    },
  );

  it.each(['owner', 'admin'])('lets an %s read every dataset the router can choose', (role) => {
    const permissions = permissionsOf(role);
    expect(DATASET_IDS.filter((id) => !canReadDataset(id, permissions))).toEqual([]);
  });

  it('describes every dataset to the router, and names no other', () => {
    const described = [...catalogPrompt().matchAll(/^- ([a-z_]+):/gm)].map((match) => match[1]);
    expect(described).toEqual([...DATASET_IDS]);
    expect(planPrompt('2026-12-04')).toContain(catalogPrompt());
  });

  it('routes urgent and needs-attention questions to the attention dataset, never to none', () => {
    const prompt = planPrompt('2026-12-04');
    expect(prompt).toContain("questions about today's priorities are attention, never null");
    expect(prompt).not.toMatch(/"tenants"/);
  });
});

describe('property names', () => {
  const PROPERTY_ID = '6f1c2a9e-4b7d-4e2f-9a31-0c8d5e7b2f14';
  const byProperty = allDatasets().filter((dataset) => dataset.paramsDoc.includes('property (property name'));

  it('lets every dataset with properties in it be narrowed to one by name', () => {
    expect(byProperty.map((dataset) => dataset.id)).toEqual(
      DATASET_IDS.filter((id) => id !== 'resident_account'),
    );
  });

  it.each(byProperty.map((dataset) => [dataset.id, dataset] as const))(
    'says %s was narrowed to one property, so Kit can name it',
    (_id, dataset) => {
      expect(dataset.describeFilters({ propertyId: PROPERTY_ID })).toContain(ONE_PROPERTY_PHRASE);
    },
  );
});
