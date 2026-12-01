import { BadRequestException } from '@nestjs/common';

import { MAX_SEARCH_TERMS, assertDateOrder, everyTerm, searchTerms, singularTerm } from './text-search.util';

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

describe('assertDateOrder', () => {
  it('accepts an open or ordered window', () => {
    expect(() => assertDateOrder('2026-11-01', undefined, ['from', 'to'])).not.toThrow();
    expect(() => assertDateOrder('2026-11-01', '2026-11-01', ['from', 'to'])).not.toThrow();
  });

  it('refuses a reversed window, naming both parameters', () => {
    expect(() => assertDateOrder('2026-11-02', '2026-11-01', ['paidFrom', 'paidTo'])).toThrow(
      new BadRequestException('`paidFrom` must be on or before `paidTo`.'),
    );
  });
});
