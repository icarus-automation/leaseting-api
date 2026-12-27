import { plateTypoPatterns, rankByPlate } from './parking-plate-search.util';

/** Whether a LIKE pattern without escapes matches the whole of `text`. */
const matchesLike = (pattern: string, text: string): boolean =>
  new RegExp(`^${pattern.replace(/%/g, '.*').replace(/_/g, '.')}$`).test(text);

const isTypoOf = (searched: string, plateKey: string): boolean =>
  plateTypoPatterns(searched).some((pattern) => matchesLike(pattern, plateKey));

describe('plateTypoPatterns', () => {
  it.each([
    ['a wrong letter', 'ABD1234'],
    ['a wrong first letter', 'XBC1234'],
    ['a wrong last digit', 'ABC1239'],
    ['a missing letter', 'AC1234'],
    ['an extra digit', 'ABC12234'],
    ['two characters swapped', 'ABC1324'],
    ['a wrong letter in part of the plate', 'ABD12'],
  ])('matches %s', (_, searched) => {
    expect(isTypoOf(searched, 'ABC1234')).toBe(true);
  });

  it.each([
    ['two wrong characters', 'ABD1235'],
    ['another plate', 'NBC8891'],
  ])('does not match %s', (_, searched) => {
    expect(isTypoOf(searched, 'ABC1234')).toBe(false);
  });

  it('does not guess at a short search', () => {
    expect(plateTypoPatterns('1243')).toEqual([]);
  });

  it('reads LIKE wildcards in the search as plain characters', () => {
    const patterns = plateTypoPatterns('AB%_\\1');

    expect(patterns).toContain('%_B\\%\\_\\\\1%');
    expect(patterns).toContain('%AB\\_\\%\\\\1%');
  });
});

describe('rankByPlate', () => {
  const ranked = (searched: string, ...plates: string[]) =>
    rankByPlate(
      searched,
      plates.map((plateNumber) => ({ plateNumber })),
    ).map((stay) => stay.plateNumber);

  it('puts the same plate first, then plates that contain it in the order given', () => {
    expect(ranked('ABC123', 'ABC 1234', 'ABC-1235', 'ABC 123')).toEqual(['ABC 123', 'ABC 1234', 'ABC-1235']);
  });

  it('leaves out plates a typo away when one matches as typed', () => {
    expect(ranked('ABC1234', 'ABC 1235', 'ABC 1234')).toEqual(['ABC 1234']);
  });

  it.each(['ABD1234', 'XBC1234', 'AC1234', 'ABBC1234', 'ABC12334', 'ACB1234'])(
    'falls back to plates a typo away from %s, whole plates first',
    (searched) => {
      expect(ranked(searched, 'ABC 12345', 'ABC 1234')).toEqual(['ABC 1234', 'ABC 12345']);
    },
  );

  it('is empty when nothing matched', () => {
    expect(ranked('ABC1234')).toEqual([]);
  });
});
