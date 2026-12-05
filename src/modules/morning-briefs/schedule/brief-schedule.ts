/**
 * When an organization's morning brief is due. Pure, so the schedule can be
 * tested against any clock: the brief is due once the organization's local
 * time reaches its send time, on its local date.
 */

export interface BriefSettings {
  enabled: boolean;
  /** "HH:mm" on a 24-hour clock. */
  sendTime: string;
  /** IANA time zone. */
  timeZone: string;
}

/** What an organization gets until someone changes it: on, at 6:00 AM Manila time. */
export const DEFAULT_BRIEF_SETTINGS: Readonly<BriefSettings> = {
  enabled: true,
  sendTime: '06:00',
  timeZone: 'Asia/Manila',
};

export const SEND_TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

export interface LocalClock {
  /** The local date, yyyy-mm-dd. */
  date: string;
  /** The local time, HH:mm. */
  time: string;
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** The wall clock in `timeZone` at `now`. */
export function localClock(now: Date, timeZone: string): LocalClock {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(now)
      .map((part) => [part.type, part.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

/** The local date as the UTC midnight the date columns use. */
export function localDay(clock: LocalClock): Date {
  return new Date(`${clock.date}T00:00:00.000Z`);
}

export interface BriefDue {
  due: boolean;
  clock: LocalClock;
}

/** Due when the brief is on and the local time has reached the send time today. */
export function briefDue(settings: BriefSettings, now: Date): BriefDue {
  const clock = localClock(now, settings.timeZone);
  return { due: settings.enabled && clock.time >= settings.sendTime, clock };
}

/** Stored settings, or the defaults for an organization that never saved any. */
export function settingsOrDefault(row: BriefSettings | null): BriefSettings {
  if (!row) return { ...DEFAULT_BRIEF_SETTINGS };
  return {
    enabled: row.enabled,
    sendTime: SEND_TIME_PATTERN.test(row.sendTime) ? row.sendTime : DEFAULT_BRIEF_SETTINGS.sendTime,
    timeZone: isValidTimeZone(row.timeZone) ? row.timeZone : DEFAULT_BRIEF_SETTINGS.timeZone,
  };
}
