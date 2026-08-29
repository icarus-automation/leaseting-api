import { z } from 'zod';

import {
  GridTranslation,
  dateFilter,
  dayCountFilter,
  defineGrid,
  flagFilter,
  textFilter,
} from '../grid-query.types';
import { applyDateWindow, applyFilter, createTranslation } from '../grid-translation.util';
import { applyProperty } from '../property-match.util';

const schema = z.object({
  tenant: textFilter,
  property: textFilter,
  active: flagFilter,
  expiringInDays: dayCountFilter,
  endFrom: dateFilter,
  endTo: dateFilter,
});

/** How an end-date window reads on this grid, as against a bill's due date. */
const END_WINDOW_LABELS = {
  fromKey: 'endFrom',
  toKey: 'endTo',
  range: 'Ends',
  from: 'Ends from',
  to: 'Ends up to',
} as const;

/** Past this many days a horizon reads better in months than in days. */
const MONTHS_READ_BETTER_FROM_DAYS = 60;
const DAYS_PER_MONTH = 30;

export const leasesGrid = defineGrid({
  id: 'leases',
  route: '/leases',
  schema,

  fieldDocs: [
    'tenant — part of the tenant\'s name',
    'property — the property or city, as the user said it',
    'active — true for leases in force now, false for past, ended or future ones',
    'expiringInDays — the renewal horizon in days, at most 365 ("ending in 2 months" -> 60)',
    'endFrom / endTo — an explicit end-date window, yyyy-mm-dd',
  ].join('\n'),

  examples: [
    '"leases expiring in the next 60 days" -> {"expiringInDays":60}',
    '"which leases end this quarter" (today 2026-08-24)',
    '  -> {"endFrom":"2026-07-01","endTo":"2026-09-30"}',
    '"ended leases in Mabini" -> {"active":false,"property":"Mabini"}',
  ].join('\n'),

  translate(parsed, references): GridTranslation {
    const translation = createTranslation();

    if (parsed.tenant) applyFilter(translation, 'q', parsed.tenant, 'Tenant');
    applyProperty(translation, parsed.property, references);

    // An expiry horizon already excludes terminated leases and everything that
    // has ended, so pairing it with `active` would be two filters saying one
    // thing — and would let the user switch off half of it from a chip.
    if (parsed.expiringInDays !== undefined) {
      const horizon = parsed.expiringInDays;
      applyFilter(translation, 'expiringInDays', horizon, 'Ending within', expiryLabel(horizon));
      return translation;
    }

    applyDateWindow(translation, { from: parsed.endFrom, to: parsed.endTo }, END_WINDOW_LABELS);

    if (parsed.active !== undefined) {
      const label = parsed.active ? 'In force now' : 'Past or ended';
      applyFilter(translation, 'active', parsed.active, 'Leases', label);
    }

    return translation;
  },
});

/** "60 days" reads worse than "2 months" once a horizon gets long. */
function expiryLabel(days: number): string {
  if (days === 0) return 'Today';
  if (days % DAYS_PER_MONTH === 0 && days >= MONTHS_READ_BETTER_FROM_DAYS) {
    return `${days / DAYS_PER_MONTH} months`;
  }
  return `${days} day${days === 1 ? '' : 's'}`;
}
