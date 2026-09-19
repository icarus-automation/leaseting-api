export const MONTH_NAMES = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
] as const;

export const MONTH_ABBREVIATIONS = MONTH_NAMES.map(
  (name) => name.charAt(0).toUpperCase() + name.slice(1, 3),
);

export const MONTH_NAME_PATTERN = new RegExp(String.raw`\b(?:${MONTH_NAMES.join('|')})\b`, 'i');
