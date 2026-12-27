/** Office contact fields staff fill in for tenants, on the organization and on a property. */

export const CONTACT_NAME_MAX = 120;
export const CONTACT_PHONE_MAX = 30;
export const OFFICE_HOURS_MAX = 120;

/** A mobile or an office landline: "+63 917 123 4567", "(02) 8123 4567". */
export const CONTACT_PHONE_PATTERN = /^(?=(?:\D*\d){7,15}\D*$)\+?[0-9(][0-9 ()-]*$/;
export const CONTACT_PHONE_MESSAGE =
  'Enter a valid phone number. Digits, an optional +, spaces, dashes, and parentheses are allowed.';

/** Text trimmed, with a blank one as null. Anything else is left for the validators. */
export function blankToNull({ value }: { value: unknown }): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/** The same for an email, which is stored in lowercase. */
export function blankEmailToNull(input: { value: unknown }): unknown {
  const value = blankToNull(input);
  return typeof value === 'string' ? value.toLowerCase() : value;
}
