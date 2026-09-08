/**
 * Fixed Asia/Manila offset. The Philippines has never observed DST, so a
 * constant is exact here and avoids pulling a timezone database into a path
 * that runs on every request.
 */
const MANILA_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Date-only "today" on the Manila clock, for comparing against @db.Date
 * columns. Those come back as UTC midnight, while `new Date()` carries the
 * current time, and comparing the two makes a lease that ends today read as
 * already ended.
 *
 * Manila rather than UTC because the people using this are on Manila time and
 * so is every date they type. Read off the UTC clock, "today" is still
 * yesterday between midnight and 8am local, which is enough to make an as-of
 * date the user picked this morning look like a date in the future.
 */
export function dateOnlyToday(): Date {
  return new Date(new Date(Date.now() + MANILA_OFFSET_MS).toISOString().slice(0, 10));
}

/**
 * The instant the current Manila day began, for slicing timestamp columns into
 * "today". `dateOnlyToday` cannot do this job: it returns UTC midnight of the
 * Manila date, which is 8am Manila. Read against a timestamp column that would
 * drop the whole first shift of the day out of "today".
 */
export function manilaDayStart(now: Date = new Date()): Date {
  const manila = now.getTime() + MANILA_OFFSET_MS;
  return new Date(Math.floor(manila / DAY_MS) * DAY_MS - MANILA_OFFSET_MS);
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
