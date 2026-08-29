import { BillStatus, BillType } from '@prisma/client';
import { z } from 'zod';

import { billTypeLabel } from '../../../reports/report-format.util';
import {
  GridTranslation,
  dateFilter,
  defineGrid,
  flagFilter,
  formatPeso,
  moneyFilter,
  textFilter,
} from '../grid-query.types';
import { applyDateWindow, applyFilter, createTranslation } from '../grid-translation.util';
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

/** How a due-date window reads on this grid, as against a lease's end date. */
const DUE_WINDOW_LABELS = {
  fromKey: 'dueFrom',
  toKey: 'dueTo',
  range: 'Due',
  from: 'Due from',
  to: 'Due up to',
} as const;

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
    const translation = createTranslation();

    if (parsed.tenant) applyFilter(translation, 'q', parsed.tenant, 'Tenant');
    applyProperty(translation, parsed.property, references);

    if (parsed.type) {
      applyFilter(translation, 'type', parsed.type, 'Type', billTypeLabel(parsed.type));
    }

    applyStatus(parsed, translation);

    // The server ignores a date window whenever overdue/dueToday is set, so
    // offering a chip for one here would let the user remove a filter that was
    // never applied.
    if (!parsed.overdue && !parsed.dueToday) {
      applyDateWindow(translation, { from: parsed.dueFrom, to: parsed.dueTo }, DUE_WINDOW_LABELS);
    }

    applyAmounts(parsed, translation);

    if (parsed.hasReading) {
      applyFilter(translation, 'hasReading', true, 'Detail', 'Has meter reading');
    }

    return translation;
  },
});

/**
 * Overdue and dueToday are both narrower than UNPAID and both already say the
 * bill is open, so the status chip would only repeat them.
 */
function applyStatus(parsed: Parsed, translation: GridTranslation): void {
  if (parsed.overdue) {
    applyFilter(translation, 'overdue', true, 'Status', 'Overdue');
    return;
  }
  if (parsed.dueToday) {
    applyFilter(translation, 'dueToday', true, 'Status', 'Due today');
    return;
  }
  if (parsed.status) {
    const label = parsed.status === BillStatus.PAID ? 'Paid' : 'Unpaid';
    applyFilter(translation, 'status', parsed.status, 'Status', label);
  }
}

function applyAmounts(parsed: Parsed, translation: GridTranslation): void {
  if (parsed.amountMin !== undefined && parsed.amountMin > 0) {
    applyFilter(translation, 'amountMin', parsed.amountMin, 'Amount from', formatPeso(parsed.amountMin));
  }
  if (parsed.amountMax !== undefined && parsed.amountMax > 0) {
    applyFilter(translation, 'amountMax', parsed.amountMax, 'Amount up to', formatPeso(parsed.amountMax));
  }
}
