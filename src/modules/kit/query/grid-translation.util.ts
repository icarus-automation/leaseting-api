import type { DateWindow } from './date-phrase.util';
import { type FilterValue, type GridFilterKey, type GridTranslation, formatDate } from './grid-query.types';

/** An empty translation, before any grid has put anything in it. */
export function createTranslation(): GridTranslation {
  return { filters: {}, chips: [], unresolved: [] };
}

/**
 * One filter and the chip that removes it, written together.
 *
 * Always together: a filter without a chip is applied invisibly, and a chip
 * without a filter offers to remove something that was never there. Every grid
 * goes through here so neither can happen by omission.
 */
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

/** How one grid words a date window it owns — "Due" for bills, "Ends" for leases. */
export interface DateWindowLabels {
  fromKey: GridFilterKey;
  toKey: GridFilterKey;
  /** Both ends given: "Due", "Ends". */
  range: string;
  /** Lower bound only: "Due from", "Ends from". */
  from: string;
  /** Upper bound only: "Due up to", "Ends up to". */
  to: string;
}

/**
 * A date window as filters plus at most one chip.
 *
 * Two bounds read as one thing to a user — "1 Aug 2026 – 31 Aug 2026" is a
 * single answer to a single question — so they come off as one thing too, with
 * both params on the chip's key. Bills and leases differ only in wording, which
 * is what the labels carry.
 */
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
