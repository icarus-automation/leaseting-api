import { nameTerms, nameWhere, sameName } from './dataset-search.util';

describe('sameName', () => {
  it('treats case and stray whitespace as the same name', () => {
    expect(sameName('Maria Santos', '  maria   SANTOS ')).toBe(true);
  });

  it('keeps a partial name apart from the full one', () => {
    expect(sameName('Maria Santos', 'Maria')).toBe(false);
  });

  it('keeps word order: a reversed name is a different string', () => {
    expect(sameName('Maria Santos', 'Santos Maria')).toBe(false);
  });
});

describe('nameTerms', () => {
  it('splits a typed name into words and drops the gaps', () => {
    expect(nameTerms('  Mark   Anthony Bello ')).toEqual(['Mark', 'Anthony', 'Bello']);
  });

  it('is empty for a blank search', () => {
    expect(nameTerms('   ')).toEqual([]);
  });
});

describe('nameWhere', () => {
  it('is empty when nothing was searched for, so the query stays unfiltered', () => {
    expect(nameWhere(undefined)).toEqual({});
  });

  it('requires every term to match one of the two name fields', () => {
    expect(nameWhere('Felix Aguilar')).toEqual({
      AND: [
        {
          OR: [
            { firstName: { contains: 'Felix', mode: 'insensitive' } },
            { lastName: { contains: 'Felix', mode: 'insensitive' } },
          ],
        },
        {
          OR: [
            { firstName: { contains: 'Aguilar', mode: 'insensitive' } },
            { lastName: { contains: 'Aguilar', mode: 'insensitive' } },
          ],
        },
      ],
    });
  });

  it('caps the term count so a pasted paragraph cannot build a huge query', () => {
    const where = nameWhere('one two three four five six seven eight');
    expect(where.AND).toHaveLength(6);
  });
});
