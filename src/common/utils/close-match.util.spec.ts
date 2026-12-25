import { closeSearchWord, isCloseTo, isCloseToEmail, letterSwaps } from './close-match.util';

const matches = (typed: string, name: string): boolean => {
  const word = closeSearchWord(typed);
  return word !== null && isCloseTo(word, name);
};

describe('closeSearchWord', () => {
  it.each([
    ['Pasilao', 'pasilao'],
    ['Peña', 'pena'],
    ["O'Brien", 'obrien'],
    ['dela-cruz', 'delacruz'],
    ['Juan@Example.com', 'juan@example.com'],
  ])('compares %s as %s', (typed, word) => {
    expect(closeSearchWord(typed)).toBe(word);
  });

  it.each(['Lim', 'uy', '301', '12b', 'unit4', 'a@', '--'])('leaves %s to match only as typed', (typed) => {
    expect(closeSearchWord(typed)).toBeNull();
  });
});

describe('isCloseTo', () => {
  it.each([
    ['a missing letter', 'Pasilao', 'Pasiliao'],
    ['an extra letter', 'Santtos', 'Santos'],
    ['a wrong letter', 'Mendosa', 'Mendoza'],
    ['a wrong first letter', 'Basiliao', 'Pasiliao'],
    ['two letters swapped', 'Satnos', 'Santos'],
    ['the first two swapped', 'aSntos', 'Santos'],
    ['a swap in a four-letter name', 'Curz', 'Cruz'],
    ['two typos in a long name', 'Hernandes', 'Hernandezs'],
    ['a misspelled start of a longer name', 'Fernad', 'Fernandez'],
    ['no accent', 'Munoz', 'Muñoz'],
  ])('accepts %s', (_, typed, name) => {
    expect(matches(typed, name)).toBe(true);
  });

  it.each([
    ['delacruz', 'Juan De La Cruz'],
    ['dela', 'De La Cruz'],
    ['lacruz', 'De La Cruz'],
    ['santosreyes', 'Santos-Reyes'],
    ['delacrux', 'De La Cruz'],
  ])('reads %s as %s, whatever the spacing', (typed, name) => {
    expect(matches(typed, name)).toBe(true);
  });

  it.each([
    ['Santos', 'Santiago'],
    ['Santos', 'San Jose'],
    ['Reyes', 'Rey'],
    ['Maria', 'Marilou'],
    ['Jose', 'Rose'],
    ['Bernardo', 'Leonardo'],
    ['rent', 'Restaurant'],
    ['late', 'Statement'],
  ])('does not take %s for %s', (typed, name) => {
    expect(matches(typed, name)).toBe(false);
  });
});

describe('isCloseToEmail', () => {
  it('compares a word with the names in front of the @, not the provider', () => {
    expect(isCloseToEmail('pasilao', 'ana.pasiliao92@gmail.com')).toBe(true);
    expect(isCloseToEmail('gmial', 'ana.pasiliao92@gmail.com')).toBe(false);
  });

  it('compares a typed address with the whole address', () => {
    expect(isCloseToEmail('ana@gmial.com', 'ana@gmail.com')).toBe(true);
    expect(isCloseToEmail('ana@gmail.com', 'leo@gmail.com')).toBe(false);
  });
});

describe('letterSwaps', () => {
  it('swaps each pair of neighbours and skips a swap that changes nothing', () => {
    expect(letterSwaps('jaun')).toEqual(['ajun', 'juan', 'janu']);
    expect(letterSwaps('anna')).toEqual(['nana', 'anan']);
  });
});
