import type { Permission } from '../../../core/auth/permissions';
import { buildDigest } from '../data/dataset-digest.util';
import { fixtureResult, fixtureRow } from '../data/dataset-fixture';
import type { KitReadOutcome } from '../data/kit-data.service';
import { type KitEntity, rowEntities, withEntities } from '../data/kit-entity';
import type { KitResident } from '../residents/resident-lookup';
import { MAX_REPLY_ENTITIES, readEntities, replyEntities } from './kit-entities.util';

const ALL: Permission[] = [
  'bills:view',
  'residents:view',
  'leases:view',
  'properties:view',
  'maintenance_requests:view',
  'payment_submissions:view',
];

const bill = (id: string): KitEntity => ({ type: 'bill', id, label: `Bill ${id}` });
const tenant = (id: string): KitEntity => ({ type: 'tenant', id, label: `Tenant ${id}` });
const unit = (id: string): KitEntity => ({ type: 'unit', id, label: `Unit ${id}`, propertyId: 'p-1' });

function records(rows: KitEntity[][], residents: KitResident[] = []): KitReadOutcome {
  return {
    kind: 'records',
    result: fixtureResult(rows.map((entities) => withEntities(fixtureRow(), entities))),
    shape: null,
    residents,
  };
}

describe('replyEntities', () => {
  it('takes every row’s main record before any row’s second one', () => {
    const outcome = records([
      [bill('b1'), tenant('t1')],
      [bill('b2'), tenant('t2')],
    ]);
    expect(replyEntities(outcome, ALL).map((entity) => entity.id)).toEqual(['b1', 'b2', 't1', 't2']);
  });

  it('puts the tenants the ask named first and dedupes by type and id', () => {
    const outcome = records(
      [
        [bill('b1'), tenant('t1')],
        [bill('b1'), tenant('t1')],
      ],
      [{ id: 't1', name: 'Maria Santos', unitNo: 'A1', propertyName: 'Lakeview' }],
    );
    expect(replyEntities(outcome, ALL)).toEqual([
      { type: 'tenant', id: 't1', label: 'Maria Santos', sublabel: 'Unit A1' },
      bill('b1'),
    ]);
  });

  it('keeps the same id under two types apart', () => {
    expect(replyEntities(records([[bill('x'), tenant('x')]]), ALL)).toHaveLength(2);
  });

  it(`caps a reply at ${MAX_REPLY_ENTITIES}`, () => {
    const rows = Array.from({ length: 10 }, (_, index) => [bill(`b${index}`), tenant(`t${index}`)]);
    const picked = replyEntities(records(rows), ALL);
    expect(picked).toHaveLength(MAX_REPLY_ENTITIES);
    expect(picked.every((entity) => entity.type === 'bill')).toBe(true);
  });

  it('leaves out records the asker cannot open, before the cap', () => {
    const outcome = records([[bill('b1'), tenant('t1'), unit('u1')]]);
    expect(replyEntities(outcome, ['residents:view']).map((entity) => entity.type)).toEqual(['tenant']);
  });

  it('gives none without known permissions, and none for reads with no records', () => {
    expect(replyEntities(records([[bill('b1')]]), undefined)).toEqual([]);
    expect(replyEntities({ kind: 'no_records_needed', shape: null }, ALL)).toEqual([]);
    expect(replyEntities({ kind: 'no_match', search: 'zzz' }, ALL)).toEqual([]);
  });

  it('offers the candidates of an ambiguous name as tenants', () => {
    const outcome: KitReadOutcome = {
      kind: 'ambiguous',
      search: 'maria',
      candidates: [
        { id: 't1', name: 'Maria Santos', unitNo: 'A1', propertyName: null },
        { id: 't2', name: 'Maria Cruz', unitNo: null, propertyName: null },
      ],
    };
    expect(replyEntities(outcome, ALL)).toEqual([
      { type: 'tenant', id: 't1', label: 'Maria Santos', sublabel: 'Unit A1' },
      { type: 'tenant', id: 't2', label: 'Maria Cruz', sublabel: undefined },
    ]);
  });
});

describe('row entities', () => {
  it('ride on the row without reaching its columns, its JSON or the model digest', () => {
    const row = withEntities(fixtureRow(), [bill('secret-bill-id')]);

    expect(rowEntities(row)).toEqual([bill('secret-bill-id')]);
    expect(Object.keys(row)).toEqual(Object.keys(fixtureRow()));
    expect(JSON.stringify(row)).not.toContain('secret-bill-id');
    expect(buildDigest(fixtureResult([row]))).not.toContain('secret-bill-id');
  });

  it('are empty for a row that carries none', () => {
    expect(rowEntities(fixtureRow())).toEqual([]);
  });
});

describe('readEntities', () => {
  it('reads null, missing and malformed values as none', () => {
    expect(readEntities(null)).toEqual([]);
    expect(readEntities(undefined)).toEqual([]);
    expect(readEntities('[]')).toEqual([]);
    expect(readEntities([{ type: 'invoice', id: 'x', label: 'x' }])).toEqual([]);
  });

  it('keeps a well-formed list', () => {
    expect(readEntities([unit('u1')])).toEqual([unit('u1')]);
  });
});
