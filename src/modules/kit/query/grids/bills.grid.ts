import { BillStatus, BillType } from '@prisma/client';
import { z } from 'zod';

import { billTypeLabel } from '../../../reports/report-format.util';
import {
  FilterChip,
  GridFilters,
  defineGrid,
  GridTranslation,
  dateFilter,
  flagFilter,
  formatDate,
  formatPeso,
  moneyFilter,
  textFilter,
} from '../grid-query.types';
import { applyProperty } from '../property-match.util';

const schema = z.object({
  tenant: textFilter,
  property: textFilter,
  status: z.enum(BillStatus).optional().catch(undefined),
  type: z.enum(BillType).optional().catch(undefined),
  overdue: flagFilter,
  dueToday: flagFilter,
  dueFrom: dateFilter,
  dueTo: dateFilter,
  amountMin: moneyFilter,
  amountMax: moneyFilter,
  hasReading: flagFilter,
});

type Parsed = z.infer<typeof schema>;

export const billsGrid = defineGrid({
  id: 'bills',
  route: '/bills',
  schema,

  fieldDocs: [
    'tenant — part of the billed tenant\'s name',
    'property — the property or city the unit is in, as the user said it',
    'status — UNPAID | PAID',
    `type — ${Object.values(BillType).join(' | ')}`,
    'overdue — true for "late", "overdue", "past due"',
    'dueToday — true only for "due today"',
    'dueFrom / dueTo — an inclusive due-date window, yyyy-mm-dd',
    'amountMin / amountMax — peso bounds on the bill amount, plain numbers',
    'hasReading — true only when the request is about meter readings',
  ].join('\n'),

  examples: [
    '"unpaid water bills over 1,000" -> {"status":"UNPAID","type":"WATER","amountMin":1000}',
    '"electric bills due this August" (today 2026-08-24)',
    '  -> {"type":"ELECTRICITY","dueFrom":"2026-08-01","dueTo":"2026-08-31"}',
    '"what is late" -> {"overdue":true}',
    '"rent under 5k for santos" -> {"type":"RENT","amountMax":5000,"tenant":"santos"}',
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

    if (parsed.type) {
      filters.type = parsed.type;
      chips.push({ key: 'type', label: 'Type', value: billTypeLabel(parsed.type) });
    }

    // Overdue and dueToday are both narrower than UNPAID and both already say
    // the bill is open, so the status chip would only repeat them.
    if (parsed.overdue) {
      filters.overdue = true;
      chips.push({ key: 'overdue', label: 'Status', value: 'Overdue' });
    } else if (parsed.dueToday) {
      filters.dueToday = true;
      chips.push({ key: 'dueToday', label: 'Status', value: 'Due today' });
    } else if (parsed.status) {
      filters.status = parsed.status;
      chips.push({
        key: 'status',
        label: 'Status',
        value: parsed.status === BillStatus.PAID ? 'Paid' : 'Unpaid',
      });
    }

    // The server ignores a date window whenever overdue/dueToday is set, so
    // offering a chip for one here would let the user remove a filter that was
    // never applied.
    if (!parsed.overdue && !parsed.dueToday) {
      applyDueWindow(parsed, filters, chips);
    }

    if (parsed.amountMin !== undefined && parsed.amountMin > 0) {
      filters.amountMin = parsed.amountMin;
      chips.push({ key: 'amountMin', label: 'Amount from', value: formatPeso(parsed.amountMin) });
    }
    if (parsed.amountMax !== undefined && parsed.amountMax > 0) {
      filters.amountMax = parsed.amountMax;
      chips.push({ key: 'amountMax', label: 'Amount up to', value: formatPeso(parsed.amountMax) });
    }

    if (parsed.hasReading) {
      filters.hasReading = true;
      chips.push({ key: 'hasReading', label: 'Detail', value: 'Has meter reading' });
    }

    return { filters, chips, unresolved };
  },
});

function applyDueWindow(parsed: Parsed, filters: GridFilters, chips: FilterChip[]): void {
  if (parsed.dueFrom) {
    filters.dueFrom = parsed.dueFrom;
  }
  if (parsed.dueTo) {
    filters.dueTo = parsed.dueTo;
  }

  if (parsed.dueFrom && parsed.dueTo) {
    chips.push({
      key: 'dueFrom,dueTo',
      label: 'Due',
      value: `${formatDate(parsed.dueFrom)} – ${formatDate(parsed.dueTo)}`,
    });
    return;
  }
  if (parsed.dueFrom) {
    chips.push({ key: 'dueFrom', label: 'Due from', value: formatDate(parsed.dueFrom) });
  }
  if (parsed.dueTo) {
    chips.push({ key: 'dueTo', label: 'Due up to', value: formatDate(parsed.dueTo) });
  }
}
