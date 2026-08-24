import { BillType } from '@prisma/client';
import { z } from 'zod';

import { billTypeLabel } from '../../../reports/report-format.util';
import {
  FilterChip,
  GridFilters,
  defineGrid,
  GridTranslation,
  flagFilter,
  formatPeso,
  moneyFilter,
  textFilter,
} from '../grid-query.types';
import { applyProperty } from '../property-match.util';

const schema = z.object({
  name: textFilter,
  property: textFilter,
  hasBalance: flagFilter,
  balanceMin: moneyFilter,
  billType: z.enum(BillType).optional().catch(undefined),
  overdueOnly: flagFilter,
  scope: z.enum(['active', 'archived', 'all']).optional().catch(undefined),
});

const SCOPE_LABEL: Record<'active' | 'archived' | 'all', string> = {
  active: 'Current only',
  archived: 'Archived only',
  all: 'Current and archived',
};

export const tenantsGrid = defineGrid({
  id: 'tenants',
  route: '/tenants',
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
    const filters: GridFilters = {};
    const chips: FilterChip[] = [];
    const unresolved: string[] = [];

    if (parsed.name) {
      filters.q = parsed.name;
      chips.push({ key: 'q', label: 'Name', value: parsed.name });
    }

    applyProperty(parsed.property, references, filters, chips, unresolved);

    if (parsed.billType) {
      filters.billType = parsed.billType;
      chips.push({ key: 'billType', label: 'Owes for', value: billTypeLabel(parsed.billType) });
    }

    if (parsed.overdueOnly) {
      filters.overdueOnly = true;
      chips.push({ key: 'overdueOnly', label: 'Balance', value: 'Past due only' });
    }

    if (parsed.balanceMin !== undefined && parsed.balanceMin > 0) {
      filters.balanceMin = parsed.balanceMin;
      chips.push({ key: 'balanceMin', label: 'Owes at least', value: formatPeso(parsed.balanceMin) });
    }

    // A bill type, a floor or a lateness rule all describe a balance, so any of
    // them means the grid is about tenants who owe — set without it, the list
    // comes back a directory of everyone under a heading promising arrears.
    const impliesBalance =
      parsed.hasBalance === true ||
      parsed.billType !== undefined ||
      parsed.overdueOnly === true ||
      (parsed.balanceMin !== undefined && parsed.balanceMin > 0);

    if (impliesBalance) {
      filters.hasBalance = true;
      // Only worth its own chip when nothing else already says "owes".
      if (chips.every((chip) => chip.key === 'q' || chip.key === 'propertyId')) {
        chips.push({ key: 'hasBalance', label: 'Balance', value: 'Owes something' });
      }
    }

    if (parsed.scope && parsed.scope !== 'active') {
      filters.scope = parsed.scope;
      chips.push({ key: 'scope', label: 'Records', value: SCOPE_LABEL[parsed.scope] });
    }

    return { filters, chips, unresolved };
  },
});
