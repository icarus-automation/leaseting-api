import { AuditAction, AuditTargetType, ChargeItemSystemKey } from '@prisma/client';

import { fastParse } from '../kit/query/fast-path';
import { gridGrammar } from '../kit/query/grid-catalog';
import type { GridReferences } from '../kit/query/grid-query.types';
import { actionsForArea } from './audit-areas';
import {
  auditActionsMatching,
  auditEntryMatchesSearch,
  auditEntryMatchesTerm,
  auditTargetTypesMatching,
  auditTermWhere,
  type AuditSearchEntry,
} from './audit-search';

const references: GridReferences = {
  properties: [{ id: 'p-1', name: 'Mabini Residences', city: 'Manila' }],
  charges: [{ name: 'Late fee', systemKey: ChargeItemSystemKey.LATE_FEE }],
};

const today = new Date('2026-08-24T00:00:00.000Z');

const hourlyRateEdit: AuditSearchEntry = {
  action: AuditAction.RATE_PLAN_EDITED,
  targetType: AuditTargetType.RATE_PLAN,
  targetLabel: 'Hourly',
  before: {},
  after: { rates: 'Updated' },
};

const dailyRateEdit: AuditSearchEntry = {
  ...hourlyRateEdit,
  targetLabel: 'Daily',
  after: { name: 'Daily', rates: 'Updated' },
};

const parkingPassEnded: AuditSearchEntry = {
  action: AuditAction.PARKING_PASS_ENDED,
  targetType: AuditTargetType.PARKING_PASS,
  targetLabel: 'ABC 123',
  before: { status: 'Active' },
  after: { status: 'Ended' },
};

const voidedPayment: AuditSearchEntry = {
  action: AuditAction.PAYMENT_VOIDED,
  targetType: AuditTargetType.PAYMENT,
  targetLabel: 'Cash 1500.00',
  before: { status: 'Recorded', amount: '1500.00' },
  after: { status: 'Voided' },
};

const recordedPayment: AuditSearchEntry = {
  action: AuditAction.PAYMENT_RECORDED,
  targetType: AuditTargetType.PAYMENT,
  targetLabel: 'Cash 20.00',
  before: null,
  after: { amount: '20.00' },
};

const rolePermissionEdit: AuditSearchEntry = {
  action: AuditAction.ROLE_UPDATED,
  targetType: AuditTargetType.ROLE,
  targetLabel: 'Cashier',
  before: { permissions: ['bills:view'] },
  after: { permissions: ['bills:view', 'bills:edit'] },
};

const roleNameEdit: AuditSearchEntry = {
  action: AuditAction.ROLE_UPDATED,
  targetType: AuditTargetType.ROLE,
  targetLabel: 'Cashier',
  before: { name: 'Cashier' },
  after: { name: 'Front desk' },
};

const memberPermissionEdit: AuditSearchEntry = {
  action: AuditAction.MEMBER_PERMISSIONS_CHANGED,
  targetType: AuditTargetType.MEMBER,
  targetLabel: 'Ana Attendant',
  before: { permissions: [] },
  after: { permissions: ['parking_passes:sell'] },
};

function filtersFor(text: string) {
  const parsed = fastParse('audit-events', text, references, today);
  expect(parsed.residue).toEqual([]);
  return gridGrammar('audit-events').translate(parsed.raw, references).filters;
}

describe('audit text and entity matching', () => {
  it('finds the hourly rate plan behind the parking pass question, not a pass lifecycle event', () => {
    const filters = filtersFor('why the hourly rate of car in parking pass is 20 per hour?');

    expect(filters).toEqual({ area: 'settings', q: 'hourly rate' });
    expect(actionsForArea('settings')).toContain(hourlyRateEdit.action);
    expect(auditEntryMatchesSearch(String(filters.q), hourlyRateEdit)).toBe(true);
    expect(auditEntryMatchesSearch(String(filters.q), dailyRateEdit)).toBe(false);
    expect(auditEntryMatchesSearch(String(filters.q), parkingPassEnded)).toBe(false);
    // The peso figure is not on the rate plan row, so it is not a required word.
    expect(auditEntryMatchesTerm('20', hourlyRateEdit)).toBe(false);
  });

  it('matches every rate plan change, and only those actions', () => {
    const filters = filtersFor('rate plan changes');

    expect(filters).toEqual({ area: 'settings', q: 'rate plan' });
    expect(auditEntryMatchesSearch(String(filters.q), hourlyRateEdit)).toBe(true);
    expect(auditEntryMatchesSearch(String(filters.q), dailyRateEdit)).toBe(true);
    expect(auditEntryMatchesSearch(String(filters.q), parkingPassEnded)).toBe(false);
    expect(auditActionsMatching('rate')).toEqual([
      AuditAction.RATE_PLAN_CREATED,
      AuditAction.RATE_PLAN_EDITED,
      AuditAction.RATE_PLAN_ARCHIVED,
    ]);
    expect(auditTargetTypesMatching('rate')).toEqual([AuditTargetType.RATE_PLAN]);
    expect(auditTermWhere('rate')).toEqual({
      OR: [
        { targetLabel: { contains: 'rate', mode: 'insensitive' } },
        { action: { in: auditActionsMatching('rate') } },
        { targetType: { in: auditTargetTypesMatching('rate') } },
        { before: { string_contains: 'rate', mode: 'insensitive' } },
        { after: { string_contains: 'rate', mode: 'insensitive' } },
      ],
    });
  });

  it('matches a void by the action and by the snapshot word', () => {
    const filters = filtersFor('voids');

    expect(filters).toEqual({ area: 'payments', action: AuditAction.PAYMENT_VOIDED });
    expect(auditEntryMatchesSearch('void', voidedPayment)).toBe(true);
    expect(auditEntryMatchesSearch('voids', voidedPayment)).toBe(true);
    expect(auditEntryMatchesTerm('void', recordedPayment)).toBe(false);
    expect(auditActionsMatching('void')).toEqual([AuditAction.PAYMENT_VOIDED]);
    expect(auditTermWhere('void')).toEqual({
      OR: [
        { targetLabel: { contains: 'void', mode: 'insensitive' } },
        { action: { in: [AuditAction.PAYMENT_VOIDED] } },
        { before: { string_contains: 'void', mode: 'insensitive' } },
        { after: { string_contains: 'void', mode: 'insensitive' } },
      ],
    });
  });

  it('matches permission edits on a role and on a member, and role edits by the role itself', () => {
    expect(filtersFor('role permission edits')).toEqual({ area: 'team', q: 'permission' });
    expect(auditEntryMatchesSearch('permission', rolePermissionEdit)).toBe(true);
    expect(auditEntryMatchesSearch('permission', memberPermissionEdit)).toBe(true);
    expect(auditEntryMatchesSearch('permission', roleNameEdit)).toBe(false);

    expect(filtersFor('role edits')).toEqual({ area: 'team', q: 'role' });
    expect(auditEntryMatchesSearch('role', roleNameEdit)).toBe(true);
    expect(auditEntryMatchesSearch('role', rolePermissionEdit)).toBe(true);
    expect(auditEntryMatchesSearch('role', memberPermissionEdit)).toBe(false);
    expect(auditActionsMatching('role')).toEqual([
      AuditAction.MEMBER_ROLE_CHANGED,
      AuditAction.ROLE_CREATED,
      AuditAction.ROLE_UPDATED,
      AuditAction.ROLE_DUPLICATED,
      AuditAction.ROLE_ACTIVATED,
      AuditAction.ROLE_DEACTIVATED,
      AuditAction.ROLE_DELETED,
    ]);
    expect(auditTargetTypesMatching('role')).toEqual([AuditTargetType.ROLE]);
  });

  it('keeps a short word off the snapshot and off lookalike actions', () => {
    expect(auditTermWhere('car')).toEqual({
      OR: [{ targetLabel: { contains: 'car', mode: 'insensitive' } }],
    });
    expect(auditActionsMatching('car')).not.toContain(AuditAction.PARKING_PASS_CARD_LINKED);
  });

  it('still matches an amount when the row actually stores one', () => {
    expect(auditEntryMatchesTerm('20', recordedPayment)).toBe(true);
    expect(auditTermWhere('20')).toEqual({
      OR: [
        { targetLabel: { contains: '20', mode: 'insensitive' } },
        { before: { string_contains: '20', mode: 'insensitive' } },
        { after: { string_contains: '20', mode: 'insensitive' } },
      ],
    });
  });

  it('reads staff actions by name and date as the actor and the day', () => {
    expect(filtersFor('what did Maria change last week')).toEqual({
      actor: 'maria',
      from: '2026-08-17',
      to: '2026-08-23',
    });
    expect(filtersFor('actions by Maria on August 24')).toEqual({
      actor: 'maria',
      from: '2026-08-24',
      to: '2026-08-24',
    });
  });
});
