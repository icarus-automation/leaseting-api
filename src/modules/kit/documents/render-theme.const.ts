/**
 * What both renderers present the same way: the palette, and the stamp in the
 * footer.
 *
 * Shared rather than copied because a PDF and a spreadsheet built from the same
 * request are the same document in two containers. When the blue drifted in one
 * file and not the other, nobody noticed until a manager put the two side by
 * side — and a timestamp that reads differently between them is worse, because
 * it looks like they were generated at different times.
 */

/**
 * Theme colours, resolved from the oklch tokens in the frontend's
 * `src/styles.css`. Hard-coded because a generated file has no cascade to read
 * them from, and a document that drifts from the app's blue looks like it came
 * from somewhere else. Update alongside `--primary` if that moves.
 */
export const INK = '#07090C';
export const MUTED = '#6E7279';
export const PRIMARY = '#2C5DBD';
export const BORDER = '#D5D7DB';
export const TINT = '#EFF5FF';
/** The rule under a table header — one step darker than the grid itself. */
export const HEADER_RULE = '#A1A5AB';
/** The lighter band in a zebra-striped table body. */
export const ZEBRA = '#FAFBFC';

/**
 * The same colour as exceljs wants it: alpha first, no hash.
 *
 * Derived rather than listed a second time — the ARGB twins were a hand-kept
 * copy of the list above, which is exactly the kind of pair that drifts.
 */
export function argb(hex: string): string {
  return `FF${hex.replace('#', '').toUpperCase()}`;
}

/** Manila time — the only clock the people reading this are on. */
export function formatStamp(date: Date): string {
  return new Intl.DateTimeFormat('en-PH', {
    timeZone: 'Asia/Manila',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}
