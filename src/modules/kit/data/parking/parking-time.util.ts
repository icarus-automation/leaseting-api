import { MANILA_OFFSET_MS } from '../../../../common/utils/date.util';
import { formatValue } from '../dataset-format.util';

const NOON_HOUR = 12;

/** An instant on the Manila clock, like "Dec 4, 2026 3:05 PM". Gate times matter to the minute. */
export function manilaDateTime(at: Date): string {
  const manila = new Date(at.getTime() + MANILA_OFFSET_MS);
  const hours = manila.getUTCHours();
  const minutes = String(manila.getUTCMinutes()).padStart(2, '0');
  const hour12 = hours % NOON_HOUR === 0 ? NOON_HOUR : hours % NOON_HOUR;
  return `${formatValue(manila, 'date')} ${hour12}:${minutes} ${hours < NOON_HOUR ? 'AM' : 'PM'}`;
}
