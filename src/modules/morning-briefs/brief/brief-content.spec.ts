import { attentionItem, attentionReport, overdueRent } from '../attention/attention.fixture';
import type { AttentionFacts } from '../attention/attention.types';
import { MAX_RESOLVED, MorningBriefContent, attentionFingerprint, departedItems, readContent } from './brief-content';

const workOrder = (days: number): AttentionFacts => ({
  kind: 'work_order',
  requestTitle: 'Leak',
  unitNo: '4B',
  residentName: 'Maria Santos',
  reason: 'not_started',
  days,
});

/** Stored content listing `ids`, uncapped: a stored brief is read back as written. */
function contentOf(ids: string[], resolvedIds: string[] = []): MorningBriefContent {
  const items = ids.map((id) => attentionItem(id, overdueRent(id, 3)));
  return {
    propertyName: 'Brickstone Residences',
    counts: attentionReport(items).counts,
    items: items.map((item) => ({ ...item, why: 'Late.' })),
    overflow: [],
    resolved: resolvedIds.map((id) => ({
      key: `bill:${id}`,
      kind: 'overdue_bill',
      title: `Item ${id}`,
      outcome: 'Paid.',
      link: { type: 'bill', id },
    })),
  };
}

describe('attentionFingerprint', () => {
  it('stays the same while a work order only ages', () => {
    const before = attentionReport([attentionItem('wo', workOrder(4))]);
    const after = attentionReport([attentionItem('wo', workOrder(5))]);
    expect(attentionFingerprint(after)).toBe(attentionFingerprint(before));
  });

  it('changes when a fact the brief states changes', () => {
    const before = attentionReport([attentionItem('late', overdueRent('late', 12, '18000.00'))]);
    const partlyPaid = attentionReport([attentionItem('late', overdueRent('late', 12, '9000.00'))]);
    const gone = attentionReport([]);
    expect(attentionFingerprint(partlyPaid)).not.toBe(attentionFingerprint(before));
    expect(attentionFingerprint(gone)).not.toBe(attentionFingerprint(before));
  });
});

describe('departedItems', () => {
  it('lists nothing for a first brief', () => {
    expect(departedItems(null, new Set())).toEqual([]);
  });

  it("lists yesterday's items that are off today's list", () => {
    const departed = departedItems({ content: contentOf(['a', 'b']), sameDay: false }, new Set(['bill:b']));
    expect(departed.map((item) => item.key)).toEqual(['bill:a']);
  });

  it('keeps what today already marked resolved, unless the item came back', () => {
    const previous = { content: contentOf(['a'], ['x', 'y']), sameDay: true };
    expect(departedItems(previous, new Set(['bill:y'])).map((item) => item.key)).toEqual(['bill:a', 'bill:x']);
  });

  it("drops yesterday's resolved items: each day starts its own list", () => {
    const previous = { content: contentOf([], ['x']), sameDay: false };
    expect(departedItems(previous, new Set())).toEqual([]);
  });

  it('does not count an item that is still on the list but past the per-kind cap as resolved', () => {
    const previous = { content: contentOf(['a']), sameDay: true };
    // Still returned by the query, only no longer among the listed items.
    expect(departedItems(previous, new Set(['bill:a']))).toEqual([]);
  });

  it(`keeps at most ${MAX_RESOLVED}`, () => {
    const ids = Array.from({ length: MAX_RESOLVED + 4 }, (_, index) => `r${index}`);
    expect(departedItems({ content: contentOf(ids), sameDay: false }, new Set())).toHaveLength(MAX_RESOLVED);
  });
});

describe('readContent', () => {
  it('reads a row missing newer fields as empty lists', () => {
    expect(readContent({ propertyName: 'Brickstone Residences' })).toMatchObject({
      items: [],
      overflow: [],
      resolved: [],
    });
    expect(readContent(null).propertyName).toBe('');
  });
});
