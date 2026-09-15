/**
 * Shared `@Transform` helpers for query-string DTOs.
 *
 * Everything in a query string arrives as a string, so each filter needs the
 * same two lines of coercion before class-validator sees it. These used to be
 * copy-pasted per DTO, which is how `overdue=false` ended up meaning `true` in
 * one place and `false` in another.
 */

/**
 * "true"/"false" to a real boolean, anything else untouched so `@IsBoolean`
 * still rejects it. Deliberately not `Boolean(value)` — that reads the string
 * "false" as true, turning a filter into its opposite without failing.
 */
export const toBoolean = ({ value }: { value: unknown }): unknown =>
  value === 'true' ? true : value === 'false' ? false : value;

/**
 * A decimal query param to a number.
 *
 * Empty string maps to undefined rather than 0: a cleared input on the client
 * serialises as `amountMin=`, and reading that as "at least ₱0" would silently
 * keep a filter the user just removed.
 */
export const toNumber = ({ value }: { value: unknown }): unknown => {
  if (value === '' || value === null || value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : value;
};

/**
 * Trims a string so whitespace-only text fails `@IsNotEmpty` instead of saving
 * as a blank. Anything else passes through for the type validators to reject.
 * Also used on body fields, multipart included, where the same problem exists.
 */
export const toTrimmed = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;
