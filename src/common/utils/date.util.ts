/**
 * Date-only "today" for comparing against @db.Date columns. Those come back
 * as UTC midnight, while `new Date()` carries the current time — comparing
 * the two makes a lease that ends today read as already ended. Truncating to
 * the UTC date keeps the boundary day inclusive.
 */
export function dateOnlyToday(): Date {
  return new Date(new Date().toISOString().slice(0, 10));
}

/**
 * Whole days from `from` to `to`, positive when `to` is later.
 *
 * Both sides are expected to be date-only (UTC midnight). Rounding rather than
 * flooring keeps the answer honest across a DST-shifted input that slipped in
 * with a non-zero time component.
 */
export function daysBetweenUtc(from: Date, to: Date): number {
  return Math.round((to.getTime() - from.getTime()) / (24 * 60 * 60 * 1000));
}
