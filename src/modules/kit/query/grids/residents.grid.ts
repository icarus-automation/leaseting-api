import { BillType } from '@prisma/client';
import { z } from 'zod';

import { billTypeLabel } from '../../../reports/report-format.util';
import {
  GridTranslation,
  defineGrid,
  flagFilter,
  formatPeso,
  moneyFilter,
  textFilter,
} from '../grid-query.types';
import { applyFilter, createTranslation } from '../grid-translation.util';
import { applyProperty } from '../property-match.util';

const RESIDENT_SCOPES = ['active', 'archived', 'all'] as const;
type ResidentScope = (typeof RESIDENT_SCOPES)[number];

const DEFAULT_SCOPE: ResidentScope = 'active';

const schema = z.object({
  name: textFilter,
  property: textFilter,
  hasBalance: flagFilter,
  balanceMin: moneyFilter,
  billType: z.enum(BillType).optional().catch(undefined),
  overdueOnly: flagFilter,
  scope: z.enum(RESIDENT_SCOPES).optional().catch(undefined),
});

type Parsed = z.infer<typeof schema>;

const SCOPE_LABEL: Record<ResidentScope, string> = {
  active: 'Current only',
  archived: 'Archived only',
  all: 'Current and archived',
};

export const residentsGrid = defineGrid({
  id: 'residents',
  route: '/residents',
  schema,

  fieldDocs: [
    'name — part of a tenant\'s first or last name',
    'property — the property or city they rent in, as the user said it ("Mabini")',
    'hasBalance — true when the request is about tenants who owe something',
    'balanceMin — a peso floor on what they owe, as a plain number ("more than 1,000" -> 1000)',
    `billType — narrows the balance to one kind of bill: ${Object.values(BillType).join(' | ')}`,
    'overdueOnly — true for "late", "overdue", "past due"; leave unset for "unpaid" or "owes"',
    'scope — active (default) | archived | all, for former or past tenants',
  ].join('\n'),

  examples: [
    '"tenants in Mabini with unpaid water bills over 1,000"',
    '  -> {"property":"Mabini","hasBalance":true,"billType":"WATER","balanceMin":1000}',
    '"who is more than 15 days late" -> {"hasBalance":true,"overdueOnly":true}',
    '"santos" -> {"name":"santos"}',
    '"former tenants" -> {"scope":"archived"}',
  ].join('\n'),

  translate(parsed, references): GridTranslation {
    const translation = createTranslation();

    if (parsed.name) applyFilter(translation, 'q', parsed.name, 'Name');
    applyProperty(translation, parsed.property, references);

    if (parsed.billType) {
      applyFilter(translation, 'billType', parsed.billType, 'Owes for', billTypeLabel(parsed.billType));
    }
    if (parsed.overdueOnly) {
      applyFilter(translation, 'overdueOnly', true, 'Balance', 'Past due only');
    }
    if (hasBalanceFloor(parsed)) {
      const floor = parsed.balanceMin as number;
      applyFilter(translation, 'balanceMin', floor, 'Owes at least', formatPeso(floor));
    }

    applyBalance(parsed, translation);

    if (parsed.scope && parsed.scope !== DEFAULT_SCOPE) {
      applyFilter(translation, 'scope', parsed.scope, 'Records', SCOPE_LABEL[parsed.scope]);
    }

    return translation;
  },
});

function hasBalanceFloor(parsed: Parsed): boolean {
  return parsed.balanceMin !== undefined && parsed.balanceMin > 0;
}

function applyBalance(parsed: Parsed, translation: GridTranslation): void {
  const describedByAnother =
    parsed.billType !== undefined || parsed.overdueOnly === true || hasBalanceFloor(parsed);

  if (!describedByAnother && parsed.hasBalance !== true) return;

  if (describedByAnother) {
    translation.filters.hasBalance = true;
    return;
  }
  applyFilter(translation, 'hasBalance', true, 'Balance', 'Owes something');
}
