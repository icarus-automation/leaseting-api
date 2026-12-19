import { kitStatus, statusEmitter } from './kit-status.util';

const tool = (toolName: string, input: unknown) => kitStatus({ phase: 'tool', toolName, input });

describe('kitStatus', () => {
  it('says Kit is thinking, then going over what it found, then writing', () => {
    expect(kitStatus({ phase: 'thinking', step: 0 })).toEqual({ phase: 'thinking', label: 'Thinking…' });
    expect(kitStatus({ phase: 'thinking', step: 2 })).toEqual({ phase: 'thinking', label: 'Going over what I found…' });
    expect(kitStatus({ phase: 'writing' })).toEqual({ phase: 'writing', label: 'Writing the answer…' });
  });

  it('names who or which unit Kit is looking up, in words the user typed', () => {
    expect(tool('find', { query: 'Patrick Toledo' }).label).toBe('Looking up Patrick Toledo…');
    expect(tool('find', { query: 'unit 3c' }).label).toBe('Looking up unit 3C…');
    expect(tool('unit_history', { unit: '102' }).label).toBe("Checking unit 102's lease history…");
    expect(tool('help_guides', { question: 'How do I refund a deposit?' }).label).toBe('Checking the Leaseting guides…');
  });

  it('names the records it reads by topic, for a tenant, a unit or a property', () => {
    expect(tool('read_records', { dataset: 'deposits', tenant: 'Patrick Toledo' }).label).toBe("Checking Patrick Toledo's deposits…");
    expect(tool('read_records', { dataset: 'unpaid_bills', property: 'Lakeview', filters: { unit: '102' } }).label).toBe(
      'Checking unpaid bills for unit 102 at Lakeview…',
    );
    expect(tool('read_records', { dataset: 'resident_account', tenant: 'Ana Reyes' }).label).toBe("Checking Ana Reyes's account…");
    expect(tool('read_records', { dataset: 'parking_sessions' }).label).toBe('Checking parking stays…');
  });

  it('never puts a tool name, a dataset id, an id or markup on the line', () => {
    const labels = [
      tool('read_records', { dataset: 'no_such_dataset' }).label,
      tool('some_new_tool', { query: 'x' }).label,
      tool('find', { query: '7d0c1e7a-4f3b-4a52-9c1e-0b8a2f6d5e41' }).label,
      tool('unit_history', { leaseId: '7d0c1e7a-4f3b-4a52-9c1e-0b8a2f6d5e41' }).label,
      tool('find', { query: '<img src=x onerror=alert(1)>' }).label,
      tool('find', 'not an object').label,
    ];

    expect(labels.slice(0, 4)).toEqual(['Looking that up…', 'Looking that up…', 'Looking that up…', 'Looking that up…']);
    expect(labels[4]).not.toMatch(/[<>]/);
    expect(labels[5]).toBe('Looking that up…');
    expect(labels.join(' ')).not.toMatch(/read_records|some_new_tool|unit_history|no_such_dataset|7d0c1e7a/);
  });

  it('keeps a long name to one short row', () => {
    expect(tool('find', { query: 'A'.repeat(120) }).label).toBe(`Looking up ${'A'.repeat(40)}…`);
  });
});

describe('statusEmitter', () => {
  it('skips a line that repeats the one just shown', () => {
    const shown: string[] = [];
    const report = statusEmitter((status) => shown.push(status.label));

    report({ phase: 'thinking', step: 0 });
    report({ phase: 'tool', toolName: 'find', input: { query: 'Patrick Toledo' } });
    report({ phase: 'tool', toolName: 'find', input: { query: 'Patrick Toledo' } });
    report({ phase: 'writing' });

    expect(shown).toEqual(['Thinking…', 'Looking up Patrick Toledo…', 'Writing the answer…']);
  });
});
