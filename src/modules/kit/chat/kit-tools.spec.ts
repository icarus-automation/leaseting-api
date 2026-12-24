import { PropertyScope } from '../../../core/auth/property-scope';
import { fixtureResult, fixtureRow } from '../data/dataset-fixture';
import type { DatasetResult, KitDataset } from '../data/dataset.types';
import type { KitReadOutcome } from '../data/kit-data.service';
import { CHAT_ROW_LIMIT } from '../data/row-limits.const';
import type { DocsSection } from '../docs/docs-library.util';
import type { KitResident } from '../residents/resident-lookup';
import {
  type KitToolContext,
  describeCalls,
  kitTools,
  newToolLog,
  readText,
  stopOnFailedRead,
} from './kit-tools';

interface TestTool {
  description: string;
  inputSchema: { safeParse: (input: unknown) => { success: boolean } };
  execute: (input: unknown, options: unknown) => Promise<string>;
}

const MARIA: KitResident = { id: 'resident-maria', name: 'Maria Santos', unitNo: 'A1', propertyName: 'Lakeview Residences' };
const OTHER_MARIA: KitResident = { id: 'resident-maria-2', name: 'Maria Santos', unitNo: '102', propertyName: 'Brickstone' };
const LIMITED = PropertyScope.forMember('manager', ['property-lakeview']);

const CONTEXT: KitToolContext = {
  organizationId: 'org-1',
  history: [{ role: 'user', content: 'Earlier question' }],
  propertyScope: LIMITED,
  permissions: ['kit:use', 'bills:view'],
  residents: [],
  recentResidentIds: ['resident-recent'],
  language: 'english',
};

function section(ref: string): DocsSection {
  return { ref, articleTitle: 'Guide', heading: ref, text: `About ${ref}`, url: `http://docs.test/${ref}` } as DocsSection;
}

function setup(context: KitToolContext = CONTEXT) {
  const data = { read: jest.fn(), find: jest.fn(), unitHistory: jest.fn() };
  const docs = { sectionsFor: jest.fn().mockResolvedValue([]) };
  const bills = { draftBill: jest.fn() };
  const log = newToolLog();
  const tools = kitTools({ data, docs, bills }, context, log) as unknown as Record<string, TestTool>;
  const call = (name: string, input: unknown) => tools[name].execute(input, { toolCallId: name, messages: [] });
  return { data, docs, bills, log, tools, call };
}

function records(result: DatasetResult, residents: KitResident[] = []): KitReadOutcome {
  return { kind: 'records', result, shape: null, residents };
}

describe('kitTools', () => {
  it('offers the four read tools and propose_bill, which only stages a bill', () => {
    expect(Object.keys(setup().tools).sort()).toEqual([
      'find',
      'help_guides',
      'propose_bill',
      'read_records',
      'unit_history',
    ]);
  });

  it('checks tool input before anything runs', () => {
    const { tools } = setup();
    expect(tools.find.inputSchema.safeParse({ query: '' }).success).toBe(false);
    expect(tools.find.inputSchema.safeParse({ query: '101' }).success).toBe(true);
    expect(tools.unit_history.inputSchema.safeParse({}).success).toBe(false);
    expect(tools.read_records.inputSchema.safeParse({ dataset: 'work_orders' }).success).toBe(false);
    expect(tools.read_records.inputSchema.safeParse({ dataset: 'leases', filters: { status: 'ended' } }).success).toBe(true);
    expect(tools.help_guides.inputSchema.safeParse({ question: 'x'.repeat(501) }).success).toBe(false);
  });

  it('lists every dataset and the overdue rule for the model', () => {
    const { description } = setup().tools.read_records;
    expect(description).toContain('- unpaid_bills: ');
    expect(description).toContain('- leases: ');
    expect(description).toContain('set overdueOnly: true');
  });
});

describe('read_records', () => {
  it('reads through the data service with the asker’s limits, a tenant and a property by name', async () => {
    const { data, log, call } = setup();
    data.read.mockResolvedValue(records(fixtureResult([fixtureRow()], false, ['one tenant', 'Lakeview Residences'])));

    const text = await call('read_records', {
      dataset: 'unpaid_bills',
      filters: { overdueOnly: true },
      tenant: 'Maria Santos',
      property: 'Lakeview',
    });

    expect(data.read).toHaveBeenCalledWith({
      organizationId: 'org-1',
      propertyScope: LIMITED,
      residents: [],
      recentResidentIds: ['resident-recent'],
      instruction: 'Maria Santos',
      history: CONTEXT.history,
      limit: CHAT_ROW_LIMIT,
      permissions: ['kit:use', 'bills:view'],
      plan: {
        topic: 'in_scope',
        shape: null,
        dataset: 'unpaid_bills',
        params: { overdueOnly: true, search: 'Maria Santos', property: 'Lakeview' },
      },
    });
    expect(text).toContain('Fixture Rows: ');
    expect(text).toContain('Maria Santos');
    expect(text).toContain('Filters applied: one tenant; Lakeview Residences');
    expect(log.reads).toHaveLength(1);
    expect(log.failure).toBeNull();
    expect(log.calls).toEqual(['read_records(unpaid_bills)']);
  });

  it('narrows to the tenants picked with @, and says so', async () => {
    const { data, call } = setup({ ...CONTEXT, residents: [MARIA] });
    data.read.mockResolvedValue(records(fixtureResult([fixtureRow()]), [MARIA]));

    const text = await call('read_records', { dataset: 'resident_account' });

    expect(data.read).toHaveBeenCalledWith(expect.objectContaining({ residents: [MARIA] }));
    expect(text).toContain('Narrowed to: Maria Santos');
  });

  it('records a failed query, so the loop stops on the failure line', async () => {
    const { data, log, call } = setup();
    data.read.mockResolvedValue({ kind: 'unavailable', reason: 'timeout', dataset: 'Unpaid Bills' });
    const stop = stopOnFailedRead(log);

    expect(stop({ steps: [] })).toBe(false);
    const text = await call('read_records', { dataset: 'unpaid_bills' });

    expect(text).toBe('These records could not be loaded just now.');
    expect(log.failure).toEqual({ dataset: 'Unpaid Bills' });
    expect(log.reads).toEqual([]);
    expect(stop({ steps: [] })).toBe(true);
  });

  it('gives the exact access line for records the asker may not read, without failing', async () => {
    const { data, log, call } = setup();
    data.read.mockResolvedValue({ kind: 'forbidden', dataset: 'parking_summary' });

    const text = await call('read_records', { dataset: 'parking_summary', filters: { period: 'today' } });

    expect(text).toContain("Tell them exactly this: \"You don't have access to parking data.");
    expect(log.failure).toBeNull();
  });
});

describe('readText', () => {
  it('asks which tenant when a name fits several, and never picks one', () => {
    const text = readText({ kind: 'ambiguous', search: 'Maria Santos', candidates: [MARIA, OTHER_MARIA] }, 'english');
    expect(text).toContain('2 tenants match "Maria Santos":');
    expect(text).toContain('- Maria Santos, Unit A1, Lakeview Residences (tenant id resident-maria)');
    expect(text).toContain('- Maria Santos, Unit 102, Brickstone (tenant id resident-maria-2)');
    expect(text).toContain('Ask which one they mean');
  });

  it('says plainly when no tenant matches, current or former', () => {
    expect(readText({ kind: 'no_match', search: 'Zed' }, 'english')).toContain(
      'No tenant matches "Zed" in their records, current or former.',
    );
  });

  it('asks which property when the one named is unclear or unknown', () => {
    expect(
      readText(
        {
          kind: 'property',
          match: {
            kind: 'ambiguous',
            search: 'Sunrise',
            candidates: [
              { id: 'p1', name: 'Sunrise Residences', city: null },
              { id: 'p2', name: 'Sunrise Tower', city: null },
            ],
          },
        },
        'english',
      ),
    ).toBe('Several of their properties match "Sunrise": Sunrise Residences; Sunrise Tower. Ask which one they mean, naming these options.');
    expect(readText({ kind: 'property', match: { kind: 'no_match', search: 'X', known: [] } }, 'english')).toBe(
      'None of their properties matches "X". Say so, and ask which property they mean.',
    );
  });

  it("gives today's attention list as the brief writes it, in the asker's language", () => {
    const attention = {
      dataset: { id: 'attention', title: 'Needs Attention Today', columns: [] } as unknown as KitDataset,
      rows: [{ propertyName: 'Sunrise', kind: 'Overdue bill', item: 'Rent · Unit 4B', why: '12 days past due.' }],
      truncated: false,
      applied: [],
    };
    const text = readText(records(attention), 'taglish');
    expect(text).toContain('Give it to the user as written');
    expect(text).toContain('Ito ang kailangang asikasuhin ngayon');
    expect(text).toContain('1. **Rent · Unit 4B:** 12 days past due.');
  });
});

describe('find', () => {
  it('searches within the asker’s limits and logs each kind of record it found', async () => {
    const { data, log, call } = setup();
    const units = fixtureResult([fixtureRow({ residentName: 'Ana Cruz' })], false, ['units']);
    data.find.mockResolvedValue({
      kind: 'found',
      query: '101',
      results: [units],
      properties: [],
      notes: ['Unit 101 exists at Sunrise, Palm Court. Unless the user already said which property, ask which one before answering about it.'],
    });

    const text = await call('find', { query: '101' });

    expect(data.find).toHaveBeenCalledWith(
      { organizationId: 'org-1', propertyScope: LIMITED, residents: [], recentResidentIds: ['resident-recent'] },
      { query: '101' },
    );
    expect(text).toContain('Matches for "101":');
    expect(text).toContain('Ana Cruz');
    expect(text).toContain('ask which one before answering about it.');
    expect(log.reads).toEqual([{ kind: 'records', result: units, shape: null, residents: [] }]);
  });

  it('lists the properties a name fits for Kit to ask about', async () => {
    const { data, call } = setup();
    data.find.mockResolvedValue({
      kind: 'found',
      query: 'Sunrise',
      results: [],
      properties: [
        { id: 'p1', name: 'Sunrise Residences', city: null },
        { id: 'p2', name: 'Sunrise Tower', city: null },
      ],
      notes: [],
    });

    expect(await call('find', { query: 'Sunrise' })).toContain('Properties: Sunrise Residences; Sunrise Tower');
  });

  it('asks about the property filter when it matches none', async () => {
    const { data, log, call } = setup();
    data.find.mockResolvedValue({ kind: 'property', match: { kind: 'no_match', search: 'Lake', known: ['Sunrise'] } });

    expect(await call('find', { query: 'Juan', property: 'Lake' })).toContain('None of their properties matches "Lake".');
    expect(log.reads).toEqual([]);
  });

  it('ends the turn on the failure line when the search errors', async () => {
    const { data, log, call } = setup();
    data.find.mockResolvedValue({ kind: 'unavailable', reason: 'timeout' });

    await call('find', { query: 'Juan' });

    expect(log.failure).toEqual({ dataset: 'Tenants' });
  });
});

describe('unit_history', () => {
  const UNIT = { id: 'u1', unitNo: '204', propertyId: 'p1', propertyName: 'Sunrise Residences', isArchived: false };

  it('gives every lease on the unit, newest first, and logs it', async () => {
    const { data, log, call } = setup();
    const leases = fixtureResult([fixtureRow({ residentName: 'Jose Rizal' })]);
    data.unitHistory.mockResolvedValue({ kind: 'records', unit: UNIT, result: leases });

    const text = await call('unit_history', { unit: '204', property: 'Sunrise' });

    expect(data.unitHistory).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: 'org-1', propertyScope: LIMITED }),
      { unit: '204', property: 'Sunrise' },
      CHAT_ROW_LIMIT,
    );
    expect(text).toContain('Unit 204 at Sunrise Residences: every lease on record, newest first.');
    expect(text).toContain('Expired and Terminated leases are past tenants.');
    expect(text).toContain('Jose Rizal');
    expect(log.reads).toHaveLength(1);
    expect(describeCalls(log)).toBe('tools: unit_history');
  });

  it('says when no unit has that number', async () => {
    const { data, call } = setup();
    data.unitHistory.mockResolvedValue({ kind: 'no_unit', unitNo: '9Z', property: 'Sunrise Residences' });

    expect(await call('unit_history', { unit: '9Z' })).toBe(
      'No unit is numbered "9Z" at Sunrise Residences in their properties. Say so and ask them to check the unit number.',
    );
  });

  it('asks which property when the number is in several', async () => {
    const { data, call } = setup();
    data.unitHistory.mockResolvedValue({
      kind: 'ambiguous_unit',
      unitNo: '101',
      candidates: [UNIT, { ...UNIT, id: 'u2', propertyName: 'Palm Court' }],
    });

    const text = await call('unit_history', { unit: '101' });

    expect(text).toContain('- Unit 204 at Sunrise Residences');
    expect(text).toContain('- Unit 204 at Palm Court');
    expect(text).toContain('Ask which property they mean');
  });

  it('ends the turn on the failure line when the leases cannot be read', async () => {
    const { data, log, call } = setup();
    data.unitHistory.mockResolvedValue({ kind: 'unavailable', reason: 'timeout' });

    await call('unit_history', { unit: '204' });

    expect(log.failure).toEqual({ dataset: 'Leases' });
  });
});

describe('help_guides', () => {
  it('gathers guide sections across lookups, each once, up to eight', async () => {
    const { docs, log, call } = setup();
    docs.sectionsFor
      .mockResolvedValueOnce([section('a'), section('b')])
      .mockResolvedValueOnce([section('b'), ...'cdefghij'.split('').map(section)]);

    const first = await call('help_guides', { question: 'How do I bill utilities?' });
    await call('help_guides', { question: 'And water?' });

    expect(docs.sectionsFor).toHaveBeenCalledWith({
      organizationId: 'org-1',
      question: 'How do I bill utilities?',
      history: CONTEXT.history,
    });
    expect(first).toContain('Found 2 guide section(s)');
    expect(log.guide?.map((entry) => entry.ref)).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
  });

  it('leaves an empty guide list when nothing covers the question, so the fallback rule applies', async () => {
    const { log, call } = setup();

    expect(await call('help_guides', { question: 'How do I sell a parking pass?' })).toContain(
      'No Leaseting guide covers this yet.',
    );
    expect(log.guide).toEqual([]);
  });
});

describe('describeCalls', () => {
  it('lists the calls a turn made for the usage log', () => {
    expect(describeCalls(newToolLog())).toBe('no tools');
    expect(describeCalls({ ...newToolLog(), calls: ['find', 'read_records(leases)'] })).toBe(
      'tools: find, read_records(leases)',
    );
  });
});
