import { SoaSmsStatus } from '@prisma/client';
import { z } from 'zod';

import { GridTranslation, dateFilter, defineGrid, textFilter } from '../grid-query.types';
import { applyDateWindow, applyFilter, applySearchWords, createTranslation } from '../grid-translation.util';
import { applyProperty } from '../property-match.util';

const schema = z.object({
  resident: textFilter,
  soaNo: textFilter,
  property: textFilter,
  smsStatus: z.enum(SoaSmsStatus).optional().catch(undefined),
  statementFrom: dateFilter,
  statementTo: dateFilter,
});

const SMS_STATUS_LABEL: Record<SoaSmsStatus, string> = {
  [SoaSmsStatus.NOT_SENT]: 'Not texted',
  [SoaSmsStatus.SENT]: 'Texted',
  [SoaSmsStatus.FAILED]: 'Text failed',
};

const STATEMENT_WINDOW_LABELS = {
  fromKey: 'statementFrom',
  toKey: 'statementTo',
  range: 'Statement date',
  from: 'Statement from',
  to: 'Statement up to',
} as const;

export const soaGrid = defineGrid({
  id: 'soa',
  route: '/soa',
  schema,

  fieldDocs: [
    'resident — part of the tenant\'s or owner\'s name, or a unit number',
    'soaNo — a statement number as written, e.g. "SOA-2026-0012"',
    'property — the property or city, as the user said it',
    `smsStatus — ${Object.values(SoaSmsStatus).join(' | ')}: whether the statement was texted to the tenant`,
    'statementFrom / statementTo — an inclusive statement-date window, yyyy-mm-dd',
  ].join('\n'),

  examples: [
    '"statements for santos last month" (today 2026-08-24)',
    '  -> {"resident":"santos","statementFrom":"2026-07-01","statementTo":"2026-07-31"}',
    '"SOAs where the text failed" -> {"smsStatus":"FAILED"}',
    '"SOA-2026-0012" -> {"soaNo":"SOA-2026-0012"}',
  ].join('\n'),

  translate(parsed, references): GridTranslation {
    const translation = createTranslation();

    applySearchWords(translation, [
      { label: 'Tenant', value: parsed.resident },
      { label: 'SOA no.', value: parsed.soaNo },
    ]);
    applyProperty(translation, parsed.property, references);
    if (parsed.smsStatus) {
      applyFilter(translation, 'smsStatus', parsed.smsStatus, 'SMS', SMS_STATUS_LABEL[parsed.smsStatus]);
    }
    applyDateWindow(translation, { from: parsed.statementFrom, to: parsed.statementTo }, STATEMENT_WINDOW_LABELS);

    return translation;
  },
});
