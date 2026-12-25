import { BadRequestException } from '@nestjs/common';

import {
  MAX_SEARCH_TERMS,
  assertDateOrder,
  containsText,
  everyTerm,
  findExactFirst,
  searchTerms,
  searchTiers,
  singularTerm,
} from './text-search.util';

describe('searchTerms', () => {
  it('splits on any whitespace, lowercases, and drops repeats', () => {
    expect(searchTerms('  Juan   SANTOS juan ')).toEqual(['juan', 'santos']);
  });

  it('is empty for a blank or missing value', () => {
    expect(searchTerms('   ')).toEqual([]);
    expect(searchTerms(undefined)).toEqual([]);
  });

  it('keeps at most the first few words', () => {
    expect(searchTerms('a b c d e f g')).toHaveLength(MAX_SEARCH_TERMS);
  });
});

describe('singularTerm', () => {
  it.each([
    ['fees', 'fee'],
    ['dues', 'due'],
    ['bus', 'bus'],
    ['fee', 'fee'],
  ])('reads %s as %s', (word, singular) => {
    expect(singularTerm(word)).toBe(singular);
  });
});

describe('everyTerm', () => {
  it('requires a match for every word', () => {
    expect(everyTerm('late fee', (term) => ({ chargeName: term }))).toEqual({
      AND: [{ chargeName: 'late' }, { chargeName: 'fee' }],
    });
  });

  it('is null when there is nothing to search for', () => {
    expect(everyTerm(' ', (term) => term)).toBeNull();
  });
});

describe('searchTiers', () => {
  interface Where {
    AND?: Where | Where[];
    OR?: Where[];
    NOT?: Where | Where[];
    notes?: object;
    id?: { in: string[] };
  }
  const match = (term: string, text: typeof containsText = containsText): Where => ({ notes: text(term) });

  it('has nothing to add for a blank search', () => {
    expect(searchTiers([], match, new Map())).toEqual({ exact: null, close: null });
  });

  it('has only the exact tier when no word has a close match', () => {
    expect(searchTiers(['late', 'fee'], match, new Map())).toEqual({
      exact: { AND: [match('late'), match('fee')] },
      close: null,
    });
  });

  it('needs every word in the close tier too, and leaves out rows that match as typed', () => {
    const { close } = searchTiers(['maria', 'pasilao'], match, new Map([['pasilao', { id: { in: ['r1'] } }]]));

    expect(close).toEqual({
      AND: [
        match('maria'),
        { OR: [match('pasilao'), { id: { in: ['r1'] } }] },
        // A NULL column counts as not matching, so its row is kept under the NOT.
        {
          NOT: {
            AND: [
              { notes: { ...containsText('maria'), not: null } },
              { notes: { ...containsText('pasilao'), not: null } },
            ],
          },
        },
      ],
    });
  });
});

describe('findExactFirst', () => {
  const tiers: Record<string, string[]> = { exact: ['e1', 'e2', 'e3'], close: ['c1', 'c2', 'c3', 'c4'] };
  const read = {
    find: jest.fn((tier: string, { skip, take }: { skip: number; take: number }) =>
      Promise.resolve(tiers[tier].slice(skip, skip + take)),
    ),
    count: jest.fn((tier: string) => Promise.resolve(tiers[tier].length)),
  };
  const page = (number: number, closeWhere: string | null = 'close') =>
    findExactFirst({ page: number, limit: 2 }, { exactWhere: 'exact', closeWhere }, read);

  beforeEach(() => jest.clearAllMocks());

  it('pages through every exact row before the first close one, with no repeats', async () => {
    const pages = await Promise.all([1, 2, 3, 4, 5].map((number) => page(number)));

    expect(pages.map(({ rows }) => rows)).toEqual([['e1', 'e2'], ['e3', 'c1'], ['c2', 'c3'], ['c4'], []]);
    expect(pages.map(({ total }) => total)).toEqual([7, 7, 7, 7, 7]);
  });

  it('reads one tier when there is no close one', async () => {
    await expect(page(2, null)).resolves.toEqual({ rows: ['e3'], total: 3 });
    expect(read.find).toHaveBeenCalledTimes(1);
    expect(read.count).toHaveBeenCalledTimes(1);
  });
});

describe('assertDateOrder', () => {
  it('accepts an open or ordered window', () => {
    expect(() => assertDateOrder('2026-11-01', undefined, ['from', 'to'])).not.toThrow();
    expect(() => assertDateOrder('2026-11-01', '2026-11-01', ['from', 'to'])).not.toThrow();
  });

  it('refuses a reversed window', () => {
    expect(() => assertDateOrder('2026-11-02', '2026-11-01', ['paidFrom', 'paidTo'])).toThrow(
      new BadRequestException('The start date must be on or before the end date.'),
    );
  });
});
