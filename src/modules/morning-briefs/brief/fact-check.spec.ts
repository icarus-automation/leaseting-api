import { statesOnlyFacts, vocabularyOf } from './fact-check';

const vocabulary = vocabularyOf(['Rent · Unit 4B · Maria Santos', '18000.00', '2026-11-22', 12, 'Brickstone Residences']);

describe('statesOnlyFacts', () => {
  it.each([
    '₱18,000 is 12 days past due.',
    '₱18,000.00 has been late since Nov 22.',
    'Maria Santos still owes ₱18,000 on unit 4B.',
    'Twelve days late, and still unpaid.',
    'Rent at Brickstone Residences is 12 days overdue.',
    'Collect it today.',
  ])('accepts %p', (sentence) => {
    expect(statesOnlyFacts(sentence, vocabulary)).toBe(true);
  });

  it.each([
    ['an amount the facts do not have', '₱19,000 is 12 days past due.'],
    ['a rounded amount', 'About ₱20,000 is past due.'],
    ['a day count the facts do not have', '₱18,000 is 14 days past due.'],
    ['a number word the facts do not have', 'Three reminders went unanswered.'],
    ['a person the facts do not name', 'Juan Cruz still owes ₱18,000.'],
    ['a unit the facts do not name', 'Unit 7C still owes ₱18,000.'],
    ['a capitalized name mid-sentence', 'The tenant told Juan it is coming.'],
    ['a year the facts do not have', 'Unpaid since 2025.'],
  ])('rejects %s', (_case, sentence) => {
    expect(statesOnlyFacts(sentence, vocabulary)).toBe(false);
  });

  it('allows an ordinary word to start a second sentence, but not a name', () => {
    expect(statesOnlyFacts('₱18,000 is late. Follow up today.', vocabulary)).toBe(true);
    expect(statesOnlyFacts('₱18,000 is late. Juan said so.', vocabulary)).toBe(false);
  });

  it('reads a negative variance by its size, so "₱250 short" matches -250.00', () => {
    expect(statesOnlyFacts('Declared ₱250 short of expected cash.', vocabularyOf(['-250.00']))).toBe(true);
  });

  it('never takes a prototype key such as "constructor" for a number word', () => {
    expect(statesOnlyFacts('The constructor is late.', vocabulary)).toBe(true);
  });
});
