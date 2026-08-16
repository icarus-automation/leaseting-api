import { normalizePhMobile } from './ph-mobile.util';

describe('normalizePhMobile', () => {
  it.each([
    ['09171234567', '639171234567'],
    ['0917 123 4567', '639171234567'],
    ['0917-123-4567', '639171234567'],
    ['+639171234567', '639171234567'],
    ['639171234567', '639171234567'],
  ])('normalizes %s', (input, expected) => {
    expect(normalizePhMobile(input)).toBe(expected);
  });

  it.each([['12345'], ['(02) 8123 4567'], ['+14155550100'], ['0917123456']])(
    'rejects %s',
    (input) => {
      expect(normalizePhMobile(input)).toBeNull();
    },
  );
});
