/**
 * The one month table the query layer reads from.
 *
 * Three copies used to exist — a full list for resolving "August" to a window,
 * an abbreviation list for printing a chip, and a third spelling of the same
 * twelve words inlined in a regex. They are the same fact, and a fourth month
 * name added to one of them is a bug in the other two.
 */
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

/** Month names as they read on a chip: "1 Aug 2026". */
export const MONTH_ABBREVIATIONS = MONTH_NAMES.map(
  (name) => name.charAt(0).toUpperCase() + name.slice(1, 3),
);

/** Matches any month name, for blanking the phrase a window was read from. */
export const MONTH_NAME_PATTERN = new RegExp(String.raw`\b(?:${MONTH_NAMES.join('|')})\b`, 'i');
