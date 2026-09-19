import type { DateWindow } from './date-phrase.util';
import { type FilterValue, type GridFilterKey, type GridTranslation, formatDate } from './grid-query.types';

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
