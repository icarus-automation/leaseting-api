import { matchesName, nameWhere } from './dataset-search.util';

describe('matchesName', () => {
  // The regression: "Felix Aguilar" matched nobody, because the whole name is
  // not a substring of either half. Kit then reported "0 rows" for a tenant
  // sitting on screen.
  it('matches a full name against separate first and last name fields', () => {
    expect(matchesName('Felix Aguilar', 'Felix Aguilar')).toBe(true);
  });

  it('matches either half on its own', () => {
    expect(matchesName('Felix Aguilar', 'Felix')).toBe(true);
    expect(matchesName('Felix Aguilar', 'Aguilar')).toBe(true);
  });

  it('ignores the order the terms were typed in', () => {
    expect(matchesName('Felix Aguilar', 'Aguilar Felix')).toBe(true);
  });

  it('ignores case and stray whitespace', () => {
    expect(matchesName('Felix Aguilar', '  felix   AGUILAR ')).toBe(true);
  });

  it('handles a middle or compound surname', () => {
    expect(matchesName('Maria Clara de los Santos', 'Maria Santos')).toBe(true);
  });

  it('requires every term to land, so a wrong surname does not match', () => {
    expect(matchesName('Felix Aguilar', 'Felix Santos')).toBe(false);
  });

  it('does not match a different person', () => {
    expect(matchesName('Mark Anthony Bello', 'Felix Aguilar')).toBe(false);
  });

  it('matches everything when nothing was searched for', () => {
    expect(matchesName('Anyone At All', undefined)).toBe(true);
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
