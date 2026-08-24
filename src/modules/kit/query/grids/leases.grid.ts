import { z } from 'zod';

import {
  FilterChip,
  GridFilters,
  defineGrid,
  GridTranslation,
  dateFilter,
  dayCountFilter,
  flagFilter,
  formatDate,
  textFilter,
} from '../grid-query.types';
import { applyProperty } from '../property-match.util';

const schema = z.object({
  tenant: textFilter,
  property: textFilter,
  active: flagFilter,
  expiringInDays: dayCountFilter,
  endFrom: dateFilter,
  endTo: dateFilter,
});

type Parsed = z.infer<typeof schema>;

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
    const filters: GridFilters = {};
    const chips: FilterChip[] = [];
    const unresolved: string[] = [];

    if (parsed.tenant) {
      filters.q = parsed.tenant;
      chips.push({ key: 'q', label: 'Tenant', value: parsed.tenant });
    }

    applyProperty(parsed.property, references, filters, chips, unresolved);

    // An expiry horizon already excludes terminated leases and everything that
    // has ended, so pairing it with `active` would be two filters saying one
    // thing — and would let the user switch off half of it from a chip.
    if (parsed.expiringInDays !== undefined) {
      filters.expiringInDays = parsed.expiringInDays;
      chips.push({
        key: 'expiringInDays',
        label: 'Ending within',
        value: expiryLabel(parsed.expiringInDays),
      });
    } else {
      applyEndWindow(parsed, filters, chips);
      if (parsed.active !== undefined) {
        filters.active = parsed.active;
        chips.push({
          key: 'active',
          label: 'Leases',
          value: parsed.active ? 'In force now' : 'Past or ended',
        });
      }
    }

    return { filters, chips, unresolved };
  },
});

/** "60 days" reads worse than "2 months" once a horizon gets long. */
function expiryLabel(days: number): string {
  if (days === 0) return 'Today';
  if (days % 30 === 0 && days >= 60) return `${days / 30} months`;
  return `${days} day${days === 1 ? '' : 's'}`;
}

function applyEndWindow(parsed: Parsed, filters: GridFilters, chips: FilterChip[]): void {
  if (parsed.endFrom) filters.endFrom = parsed.endFrom;
  if (parsed.endTo) filters.endTo = parsed.endTo;

  if (parsed.endFrom && parsed.endTo) {
    chips.push({
      key: 'endFrom,endTo',
      label: 'Ends',
      value: `${formatDate(parsed.endFrom)} – ${formatDate(parsed.endTo)}`,
    });
    return;
  }
  if (parsed.endFrom) {
    chips.push({ key: 'endFrom', label: 'Ends from', value: formatDate(parsed.endFrom) });
  }
  if (parsed.endTo) {
    chips.push({ key: 'endTo', label: 'Ends up to', value: formatDate(parsed.endTo) });
  }
}
