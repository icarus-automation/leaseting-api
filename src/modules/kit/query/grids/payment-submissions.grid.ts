import { BillType, PaymentSubmissionStatus } from '@prisma/client';
import { z } from 'zod';

import { billTypeLabel } from '../../../reports/report-format.util';
import { GridTranslation, dateFilter, defineGrid, moneyFilter, textFilter } from '../grid-query.types';
import {
  applyAmountBounds,
  applyDateWindow,
  applyFilter,
  applySearchWords,
  createTranslation,
} from '../grid-translation.util';
import { applyProperty } from '../property-match.util';

const schema = z.object({
  resident: textFilter,
  reference: textFilter,
  property: textFilter,
  status: z.enum(PaymentSubmissionStatus).optional().catch(undefined),
  billType: z.enum(BillType).optional().catch(undefined),
  paidFrom: dateFilter,
  paidTo: dateFilter,
  amountMin: moneyFilter,
  amountMax: moneyFilter,
});

const STATUS_LABEL: Record<PaymentSubmissionStatus, string> = {
  [PaymentSubmissionStatus.PENDING_REVIEW]: 'Waiting for review',
  [PaymentSubmissionStatus.APPROVED]: 'Approved',
  [PaymentSubmissionStatus.REJECTED]: 'Rejected',
  [PaymentSubmissionStatus.CANCELLED]: 'Cancelled',
};

const PAID_WINDOW_LABELS = {
  fromKey: 'paidFrom',
  toKey: 'paidTo',
  range: 'Paid',
  from: 'Paid from',
  to: 'Paid up to',
} as const;

export const paymentSubmissionsGrid = defineGrid({
  id: 'payment-submissions',
  route: '/payment-submissions',
  schema,

  fieldDocs: [
    'resident — part of the paying tenant\'s name',
    'reference — a reference or transaction number, or the bank or wallet paid into ("GCash")',
    'property — the property or city, as the user said it',
    'status — PENDING_REVIEW (waiting, to review) | APPROVED | REJECTED | CANCELLED',
    `billType — the kind of bill being paid: ${Object.values(BillType).join(' | ')}`,
    'paidFrom / paidTo — an inclusive window of the day the tenant says they paid, yyyy-mm-dd',
    'amountMin / amountMax — peso bounds on the amount sent, plain numbers',
  ].join('\n'),

  examples: [
    '"proofs waiting for review" -> {"status":"PENDING_REVIEW"}',
    '"gcash payments over 5k this month" (today 2026-08-24)',
    '  -> {"reference":"gcash","amountMin":5000,"paidFrom":"2026-08-01","paidTo":"2026-08-31"}',
    '"rejected rent proofs from santos" -> {"status":"REJECTED","billType":"RENT","resident":"santos"}',
  ].join('\n'),

  translate(parsed, references): GridTranslation {
    const translation = createTranslation();

    applySearchWords(translation, [
      { label: 'Tenant', value: parsed.resident },
      { label: 'Reference', value: parsed.reference },
    ]);
    applyProperty(translation, parsed.property, references);
    if (parsed.status) applyFilter(translation, 'status', parsed.status, 'Status', STATUS_LABEL[parsed.status]);
    if (parsed.billType) {
      applyFilter(translation, 'billType', parsed.billType, 'For', billTypeLabel(parsed.billType));
    }
    applyDateWindow(translation, { from: parsed.paidFrom, to: parsed.paidTo }, PAID_WINDOW_LABELS);
    applyAmountBounds(translation, parsed.amountMin, parsed.amountMax);

    return translation;
  },
});
