import { BillStatus, BillType } from '@prisma/client';
import { z } from 'zod';

import { billTypeLabel } from '../../../reports/report-format.util';
import {
  GridTranslation,
  dateFilter,
  defineGrid,
  flagFilter,
  moneyFilter,
  textFilter,
} from '../grid-query.types';
import { applyAmountBounds, applyDateWindow, applyFilter, createTranslation } from '../grid-translation.util';
import { applyProperty } from '../property-match.util';
import { applyCharge } from '../charge-match.util';

const schema = z.object({
  resident: textFilter,
  property: textFilter,
  charge: textFilter,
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

const STATUS_LABELS: Record<BillStatus, string> = {
  [BillStatus.UNPAID]: 'Unpaid',
  [BillStatus.PAID]: 'Paid',
  [BillStatus.CANCELLED]: 'Cancelled',
};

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
    'resident — part of the billed tenant\'s name',
    'property — the property or city the unit is in, as the user said it',
    'charge — a named charge on the bill, as the user said it: "Late fee", "Key Deposit", "Monthly parking".',
    '  A late fee or penalty is a charge, not lateness: "late fees" sets charge, never overdue.',
    'status — UNPAID | PAID | CANCELLED. CANCELLED only when the user asks for cancelled bills.',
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
    '"rent under 5k for santos" -> {"type":"RENT","amountMax":5000,"resident":"santos"}',
    '"Late fee" -> {"charge":"Late fee"}',
    '"unpaid late fees for santos" -> {"charge":"Late fee","status":"UNPAID","resident":"santos"}',
  ].join('\n'),

  translate(parsed, references): GridTranslation {
    const translation = createTranslation();

    if (parsed.resident) applyFilter(translation, 'q', parsed.resident, 'Tenant');
    applyProperty(translation, parsed.property, references);
    applyCharge(translation, parsed.charge, references);

    if (parsed.type) {
      applyFilter(translation, 'type', parsed.type, 'Type', billTypeLabel(parsed.type));
    }

    applyStatus(parsed, translation);

    if (!parsed.overdue && !parsed.dueToday) {
      applyDateWindow(translation, { from: parsed.dueFrom, to: parsed.dueTo }, DUE_WINDOW_LABELS);
    }

    applyAmountBounds(translation, parsed.amountMin, parsed.amountMax);

    if (parsed.hasReading) {
      applyFilter(translation, 'hasReading', true, 'Detail', 'Has meter reading');
    }

    return translation;
  },
});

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
    const label = STATUS_LABELS[parsed.status];
    applyFilter(translation, 'status', parsed.status, 'Status', label);
  }
}
