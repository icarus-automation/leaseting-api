export const PARKING_WALL_TIME_ZONE = 'Asia/Manila';
export const MINUTES_PER_DAY = 1440;
export const OVERTIME_INCREMENT_MINUTES = 60;

const manilaClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: PARKING_WALL_TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export function minuteOfDayInManila(date: Date): number {
  const parts = manilaClock.formatToParts(date);
  const hour = Number(parts.find((part) => part.type === 'hour')?.value);
  const minute = Number(parts.find((part) => part.type === 'minute')?.value);
  return hour * 60 + minute;
}

export function isInParkingWindow(
  minuteOfDay: number,
  windowStartMinute: number,
  windowEndMinute: number,
): boolean {
  if (windowStartMinute === windowEndMinute) return false;
  if (windowStartMinute < windowEndMinute) {
    return minuteOfDay >= windowStartMinute && minuteOfDay < windowEndMinute;
  }
  return minuteOfDay >= windowStartMinute || minuteOfDay < windowEndMinute;
}

export function assertParkingWindowPair(
  windowStartMinute: number | null,
  windowEndMinute: number | null,
): void {
  const startMissing = windowStartMinute === null;
  const endMissing = windowEndMinute === null;
  if (startMissing !== endMissing) {
    throw new Error('Set both window start and end, or neither.');
  }
  if (startMissing || endMissing) return;
  if (windowStartMinute === windowEndMinute) {
    throw new Error('Window start and end must differ.');
  }
}

export function splitStayByWindow(
  billableStart: Date,
  exitAt: Date,
  windowStartMinute: number,
  windowEndMinute: number,
): { inWindowMinutes: number; outWindowMinutes: number } {
  const totalMinutes = Math.max(
    0,
    Math.floor((exitAt.getTime() - billableStart.getTime()) / 60_000),
  );
  let inWindowMinutes = 0;
  let outWindowMinutes = 0;
  for (let offset = 0; offset < totalMinutes; offset += 1) {
    const instant = new Date(billableStart.getTime() + offset * 60_000);
    if (isInParkingWindow(minuteOfDayInManila(instant), windowStartMinute, windowEndMinute)) {
      inWindowMinutes += 1;
    } else {
      outWindowMinutes += 1;
    }
  }
  return { inWindowMinutes, outWindowMinutes };
}
