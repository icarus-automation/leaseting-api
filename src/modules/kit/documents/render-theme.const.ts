export const INK = '#07090C';
export const MUTED = '#6E7279';
export const PRIMARY = '#2C5DBD';
export const BORDER = '#D5D7DB';
export const TINT = '#EFF5FF';
export const HEADER_RULE = '#A1A5AB';
export const ZEBRA = '#FAFBFC';

export function argb(hex: string): string {
  return `FF${hex.replace('#', '').toUpperCase()}`;
}

export function formatStamp(date: Date): string {
  return new Intl.DateTimeFormat('en-PH', {
    timeZone: 'Asia/Manila',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}
