import { dataPlanSchema, describePlan, planPrompt } from './data-plan';

describe('dataPlanSchema', () => {
  it('reads a routed in-scope plan', () => {
    const plan = dataPlanSchema.parse({
      topic: 'in_scope',
      dataset: 'unpaid_bills',
      params: { minDaysOverdue: 30 },
    });
    expect(plan).toEqual({
      topic: 'in_scope',
      dataset: 'unpaid_bills',
      params: { minDaysOverdue: 30 },
    });
  });

  it('reads a refusal', () => {
    expect(dataPlanSchema.parse({ topic: 'off_topic', dataset: null })).toMatchObject({
      topic: 'off_topic',
      dataset: null,
    });
  });

  it('answers rather than refuses when topic comes back unrecognisable', () => {
    // A garbled field is a router that failed to decide. Refusing on it would
    // lock the user out of their own assistant over a bad completion.
    expect(dataPlanSchema.parse({ topic: 'maybe?', dataset: null }).topic).toBe('in_scope');
  });

  it('treats a missing topic as in scope', () => {
    expect(dataPlanSchema.parse({ dataset: 'tenants' }).topic).toBe('in_scope');
  });

  it('reads the document shape that decides the file format', () => {
    const plan = dataPlanSchema.parse({ topic: 'in_scope', shape: 'list', dataset: 'tenants' });
    expect(plan.shape).toBe('list');
  });

  it('leaves shape unset on a turn that asked for no file', () => {
    // Nullish rather than strictly null: the router omits the key entirely on
    // the turns that want no file, which is most of them. Either way it means
    // "no opinion", and resolveFormat treats both the same.
    expect(dataPlanSchema.parse({ topic: 'in_scope', dataset: null }).shape ?? null).toBeNull();
  });

  it('degrades an unusable shape to null rather than guessing a format', () => {
    // Null falls through to PDF in resolveFormat, which is the safe medium:
    // prose in a spreadsheet is a mess, a small grid on a page is fine.
    expect(dataPlanSchema.parse({ topic: 'in_scope', shape: 'excel' }).shape).toBeNull();
  });

  it('degrades an unusable dataset to no dataset instead of failing the turn', () => {
    expect(dataPlanSchema.parse({ topic: 'in_scope', dataset: 42 }).dataset).toBeNull();
  });

  it('degrades unusable params rather than dropping the dataset with them', () => {
    const plan = dataPlanSchema.parse({ topic: 'in_scope', dataset: 'tenants', params: 'nope' });
    expect(plan.dataset).toBe('tenants');
    expect(plan.params).toBeNull();
  });
});

describe('describePlan', () => {
  it('records a refusal', () => {
    expect(describePlan({ topic: 'off_topic', dataset: null, params: null })).toBe('off_topic');
  });

  it('records a turn that needed no records', () => {
    expect(describePlan({ topic: 'in_scope', dataset: null, params: null })).toBe(
      'in_scope, no dataset',
    );
  });

  it('records the shape, so a surprising format can be traced to its routing', () => {
    expect(describePlan({ topic: 'in_scope', shape: 'list', dataset: null, params: null })).toBe(
      'in_scope, list, no dataset',
    );
  });

  it('records the dataset and the filters it was run with', () => {
    const detail = describePlan({
      topic: 'in_scope',
      dataset: 'leases',
      params: { status: 'ended' },
    });
    expect(detail).toBe('in_scope, leases {"status":"ended"}');
  });
});

describe('planPrompt', () => {
  const prompt = planPrompt('2026-08-16');

  it('states today, so relative dates resolve', () => {
    expect(prompt).toContain('2026-08-16');
  });

  it('carries the dataset catalog, so routing cannot drift from what exists', () => {
    expect(prompt).toContain('unpaid_bills');
  });

  it('closes the loophole that let an off-topic request through as a file', () => {
    expect(prompt).toContain('an off-topic document is still off topic');
  });

  it('asks for the document shape, which is what fixes the file format', () => {
    expect(prompt).toContain('"shape": "list" | "letter" | null');
    expect(prompt).toContain('"a demand letter for Maria Santos" -> letter');
    expect(prompt).toContain('"export all my tenants" -> list');
  });

  it('does not let the wording of a request stand in for what the file is', () => {
    expect(prompt).toContain('"Report" is not a');
  });

  it('names the filter that keeps a tenant directory from listing everyone', () => {
    expect(prompt).toContain('hasBalance: true');
  });

  it('keeps greetings and bare follow-ups in scope', () => {
    expect(prompt).toContain('"hi" -> in_scope');
    expect(prompt).toContain('"why?" -> in_scope');
  });

  // The blank-notice regression started here: routing a notice for a named
  // tenant to "no records needed" guarantees a document full of dashes.
  it('routes a notice for a named party to their records', () => {
    expect(prompt).toContain('put that name in `search`');
    expect(prompt).toContain("needs Maria Santos's balance");
  });
});
