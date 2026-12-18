import type { Permission } from '../../../core/auth/permissions';
import { buildDigest } from '../data/dataset-digest.util';
import { fixtureResult, fixtureRow } from '../data/dataset-fixture';
import type { KitReadOutcome } from '../data/kit-data.service';
import { type KitEntity, rowEntities, withEntities } from '../data/kit-entity';
import type { KitResident } from '../residents/resident-lookup';
import { MAX_REPLY_ENTITIES, type ReplyUse, readEntities, replyEntities, turnEntities } from './kit-entities.util';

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

/** A reply that states every row and names everyone the read found. */
function usingAll(outcome: KitReadOutcome): ReplyUse {
  if (outcome.kind === 'ambiguous') return { text: outcome.candidates.map((c) => c.name).join(' or '), rows: [] };
  if (outcome.kind !== 'records') return { text: '', rows: [] };
  return { text: outcome.residents.map((r) => r.name).join(', '), rows: outcome.result.rows };
}

describe('replyEntities', () => {
  it('takes every row’s main record before any row’s second one', () => {
    const outcome = records([
      [bill('b1'), tenant('t1')],
      [bill('b2'), tenant('t2')],
    ]);
    expect(replyEntities(outcome, ALL, usingAll(outcome)).map((entity) => entity.id)).toEqual(['b1', 'b2', 't1', 't2']);
  });

  it('puts the tenants the ask named first and dedupes by type and id', () => {
    const outcome = records(
      [
        [bill('b1'), tenant('t1')],
        [bill('b1'), tenant('t1')],
      ],
      [{ id: 't1', name: 'Maria Santos', unitNo: 'A1', propertyName: 'Lakeview' }],
    );
    expect(replyEntities(outcome, ALL, usingAll(outcome))).toEqual([
      { type: 'tenant', id: 't1', label: 'Maria Santos', sublabel: 'Unit A1' },
      bill('b1'),
    ]);
  });

  it('keeps the same id under two types apart', () => {
    const outcome = records([[bill('x'), tenant('x')]]);
    expect(replyEntities(outcome, ALL, usingAll(outcome))).toHaveLength(2);
  });

  it(`caps a reply at ${MAX_REPLY_ENTITIES}`, () => {
    const rows = Array.from({ length: 10 }, (_, index) => [bill(`b${index}`), tenant(`t${index}`)]);
    const outcome = records(rows);
    const picked = replyEntities(outcome, ALL, usingAll(outcome));
    expect(picked).toHaveLength(MAX_REPLY_ENTITIES);
    expect(picked.every((entity) => entity.type === 'bill')).toBe(true);
  });

  it('leaves out records the asker cannot open, before the cap', () => {
    const outcome = records([[bill('b1'), tenant('t1'), unit('u1')]]);
    expect(replyEntities(outcome, ['residents:view'], usingAll(outcome)).map((entity) => entity.type)).toEqual(['tenant']);
  });

  it('gives none without known permissions, and none for reads with no records', () => {
    const outcome = records([[bill('b1')]]);
    expect(replyEntities(outcome, undefined, usingAll(outcome))).toEqual([]);
    expect(replyEntities({ kind: 'no_records_needed', shape: null }, ALL, { text: '', rows: [] })).toEqual([]);
    expect(replyEntities({ kind: 'no_match', search: 'zzz' }, ALL, { text: '', rows: [] })).toEqual([]);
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
    expect(replyEntities(outcome, ALL, usingAll(outcome))).toEqual([
      { type: 'tenant', id: 't1', label: 'Maria Santos', sublabel: 'Unit A1' },
      { type: 'tenant', id: 't2', label: 'Maria Cruz', sublabel: undefined },
    ]);
  });
});

describe('replyEntities for the records a reply used', () => {
  const maria = { id: 't1', name: 'Maria Santos', unitNo: 'A1', propertyName: null };
  const ana = { id: 't2', name: 'Ana Reyes', unitNo: null, propertyName: null };

  it('links only the rows the reply stated', () => {
    const outcome = records([[bill('b1')], [bill('b2')], [bill('b3')]]);
    const rows = outcome.kind === 'records' ? outcome.result.rows : [];
    expect(replyEntities(outcome, ALL, { text: '', rows: [rows[1]] })).toEqual([bill('b2')]);
    expect(replyEntities(outcome, ALL, { text: '', rows: [] })).toEqual([]);
  });

  it('links a named tenant only when the reply names them', () => {
    const outcome = records([], [maria]);
    expect(replyEntities(outcome, ALL, { text: 'Maria Santos owes ₱1,000.', rows: [] })).toHaveLength(1);
    expect(replyEntities(outcome, ALL, { text: 'Here is a reminder for [Tenant name].', rows: [] })).toEqual([]);
  });

  it('links only the ambiguous candidates the reply offers', () => {
    const outcome: KitReadOutcome = { kind: 'ambiguous', search: 'a', candidates: [maria, ana] };
    expect(replyEntities(outcome, ALL, { text: 'Did you mean Ana Reyes?', rows: [] })).toEqual([
      { type: 'tenant', id: 't2', label: 'Ana Reyes', sublabel: undefined },
    ]);
  });
});

describe('turnEntities across a turn’s reads', () => {
  const named = (name: string, entities: KitEntity[]): KitReadOutcome => ({
    kind: 'records',
    result: fixtureResult([withEntities(fixtureRow({ residentName: name }), entities)]),
    shape: null,
    residents: [],
  });

  it('links what each read returned that the reply names, in call order, each once', () => {
    const reads = [named('Ana Cruz', [unit('u1')]), named('Ana Cruz', [unit('u1'), bill('b1')]), named('Ben Reyes', [bill('b2')])];

    expect(turnEntities(reads, ALL, 'Ana Cruz rents the unit and owes one bill.')).toEqual([unit('u1'), bill('b1')]);
  });

  it('links every item of today’s attention list, since the reply gives it whole', () => {
    const attention: KitReadOutcome = {
      kind: 'records',
      result: {
        ...fixtureResult([withEntities({ item: 'Rent' }, [bill('b1')]), withEntities({ item: 'Leak' }, [bill('b2')])]),
        dataset: { ...fixtureResult([]).dataset, id: 'attention' },
      },
      shape: null,
      residents: [],
    };

    expect(turnEntities([attention], ALL, 'Here is today’s list.')).toEqual([bill('b1'), bill('b2')]);
  });

  it('links nothing without reads, or when the asker’s permissions are unknown', () => {
    expect(turnEntities([], ALL, 'Hello.')).toEqual([]);
    expect(turnEntities([named('Ana Cruz', [bill('b1')])], undefined, 'Ana Cruz owes.')).toEqual([]);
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
