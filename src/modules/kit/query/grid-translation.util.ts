import type { DateWindow } from './date-phrase.util';
import { type FilterValue, type GridFilterKey, type GridTranslation, formatDate, formatPeso } from './grid-query.types';

export function createTranslation(): GridTranslation {
  return { filters: {}, chips: [], unresolved: [] };
}

export function applyFilter(
  translation: GridTranslation,
  key: GridFilterKey,
  value: FilterValue,
  label: string,
  display: string = String(value),
): void {
  translation.filters[key] = value;
  translation.chips.push({ key, label, value: display });
}

export interface DateWindowLabels {
  fromKey: GridFilterKey;
  toKey: GridFilterKey;
  range: string;
  from: string;
  to: string;
}

export function applyDateWindow(
  translation: GridTranslation,
  window: Partial<DateWindow>,
  labels: DateWindowLabels,
): void {
  const { from, to } = window;
  if (from) translation.filters[labels.fromKey] = from;
  if (to) translation.filters[labels.toKey] = to;

  if (from && to) {
    translation.chips.push({
      key: `${labels.fromKey},${labels.toKey}`,
      label: labels.range,
      value: `${formatDate(from)} to ${formatDate(to)}`,
    });
    return;
  }
  if (from) translation.chips.push({ key: labels.fromKey, label: labels.from, value: formatDate(from) });
  if (to) translation.chips.push({ key: labels.toKey, label: labels.to, value: formatDate(to) });
}

/** Peso bounds as `amountMin` / `amountMax`. A zero bound narrows nothing and is left out. */
export function applyAmountBounds(translation: GridTranslation, min: number | undefined, max: number | undefined): void {
  if (min !== undefined && min > 0) applyFilter(translation, 'amountMin', min, 'Amount from', formatPeso(min));
  if (max !== undefined && max > 0) applyFilter(translation, 'amountMax', max, 'Amount up to', formatPeso(max));
}

export interface SearchPart {
  label: string;
  value: string | undefined;
}

/**
 * Several free-text fields that a route searches through its one `q`, which
 * needs every word to match somewhere. One chip per part, all keyed `q`.
 */
export function applySearchWords(translation: GridTranslation, parts: SearchPart[]): void {
  const present = parts.filter((part): part is { label: string; value: string } => Boolean(part.value));
  if (!present.length) return;
  translation.filters.q = present.map((part) => part.value).join(' ');
  for (const part of present) translation.chips.push({ key: 'q', label: part.label, value: part.value });
}
