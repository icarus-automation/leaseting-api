import { Matches } from 'class-validator';

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** A calendar day as yyyy-mm-dd, with a message that shows the expected shape. */
export function IsDateOnly(): PropertyDecorator {
  return Matches(DATE_ONLY, { message: '$property must be a date like 2026-10-30' });
}
