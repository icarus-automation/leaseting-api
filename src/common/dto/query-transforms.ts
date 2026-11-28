import { normalizePersonName } from '../utils/person-name.util';

export const toBoolean = ({ value }: { value: unknown }): unknown =>
  value === 'true' ? true : value === 'false' ? false : value;

export const toNumber = ({ value }: { value: unknown }): unknown => {
  if (value === '' || value === null || value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : value;
};

export const toTrimmed = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

/** A person's name as it is stored: see normalizePersonName. */
export const toPersonName = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? normalizePersonName(value) : value;
