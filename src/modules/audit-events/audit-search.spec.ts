import { AuditAction, AuditTargetType, ChargeItemSystemKey } from '@prisma/client';

import { MAX_SEARCH_TERMS } from '../../common/utils/text-search.util';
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
  containsLikePattern,
  MAX_SNAPSHOT_MATCHES,
  snapshotMatchSql,
  snapshotNeedle,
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

const rateOverride: AuditSearchEntry = {
  action: AuditAction.PARKING_RATE_OVERRIDDEN,
  targetType: AuditTargetType.PARKING_SESSION,
  targetLabel: 'ABC 123 · A3KD9MPQ',
  before: { ratePlan: 'Daily', fee: '1200.00' },
  after: { ratePlan: 'Hourly', fee: '3500.00' },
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
    // The word alone also finds a rate override at the gate; the settings area keeps it out of plan changes.
    expect(auditActionsMatching('rate')).toEqual([
      AuditAction.RATE_PLAN_CREATED,
      AuditAction.RATE_PLAN_EDITED,
      AuditAction.RATE_PLAN_ARCHIVED,
      AuditAction.RATE_PLAN_DELETED,
      AuditAction.PARKING_RATE_OVERRIDDEN,
    ]);
    expect(actionsForArea('settings')).not.toContain(rateOverride.action);
    expect(auditEntryMatchesSearch('rate', rateOverride)).toBe(true);
    expect(auditTargetTypesMatching('rate')).toEqual([AuditTargetType.RATE_PLAN]);
    expect(auditTermWhere('rate')).toEqual({
      OR: [
        { targetLabel: { contains: 'rate', mode: 'insensitive' } },
        { action: { in: auditActionsMatching('rate') } },
        { targetType: { in: auditTargetTypesMatching('rate') } },
      ],
    });
  });

  it('finds the plan switch at Vehicle Out by "override", in any form', () => {
    for (const word of ['override', 'overrides', 'overridden', 'overrode', 'overriding', 'OVERRIDE']) {
      expect(auditActionsMatching(word)).toEqual([AuditAction.PARKING_RATE_OVERRIDDEN]);
      expect(auditEntryMatchesSearch(word, rateOverride)).toBe(true);
    }
    expect(auditEntryMatchesSearch('override', hourlyRateEdit)).toBe(false);
    expect(auditEntryMatchesSearch('override', parkingPassEnded)).toBe(false);
    // "over" is a word on its own, not a stem of "overridden".
    expect(auditActionsMatching('over')).toEqual([]);
  });

  it('reads override questions as the gate override action, not a rate plan edit', () => {
    const override = { area: 'parking', action: AuditAction.PARKING_RATE_OVERRIDDEN };

    expect(filtersFor('override')).toEqual(override);
    expect(filtersFor('rate plan overrides')).toEqual(override);
    expect(filtersFor('which attendants switched plans at vehicle out')).toEqual(override);
    expect(filtersFor('best rate overridden at the exit')).toEqual(override);
    expect(filtersFor('overrides by Ana')).toEqual({ ...override, actor: 'ana' });
    expect(actionsForArea('parking')).toContain(AuditAction.PARKING_RATE_OVERRIDDEN);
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
      ],
    });
  });

  it('matches the snapshot through the ids the SQL search found', () => {
    expect(auditTermWhere('rates', ['event-2', 'event-1'])).toEqual({
      OR: [
        { targetLabel: { contains: 'rate', mode: 'insensitive' } },
        { action: { in: auditActionsMatching('rate') } },
        { targetType: { in: auditTargetTypesMatching('rate') } },
        { id: { in: ['event-2', 'event-1'] } },
      ],
    });
    // Never a Prisma Json filter: on jsonb those emit lower(jsonb), which Postgres rejects.
    expect(JSON.stringify(auditTermWhere('hourly', ['event-1']))).not.toMatch(/before|after|string_contains/);
  });

  it('ignores snapshot ids for a word too short to search the snapshot', () => {
    expect(auditTermWhere('car', ['event-1'])).toEqual({
      OR: [{ targetLabel: { contains: 'car', mode: 'insensitive' } }],
    });
  });

  it('searches the snapshot for words of four letters or more, and for numbers', () => {
    expect(snapshotNeedle('  Hourly ')).toBe('hourly');
    expect(snapshotNeedle('Rates')).toBe('rate');
    expect(snapshotNeedle('20')).toBe('20');
    expect(snapshotNeedle('car')).toBeNull();
    expect(snapshotNeedle('   ')).toBeNull();
  });

  it('casts both snapshots to text and searches them case-insensitively', () => {
    const sql = snapshotMatchSql('org-1', 'hourly');

    expect(sql.text.replace(/\s+/g, ' ')).toContain(
      '"organization_id" = $1 AND ("before"::text ILIKE $2 OR "after"::text ILIKE $3)',
    );
    expect(sql.text).toContain('ORDER BY "created_at" DESC, "id" DESC');
    expect(sql.values).toEqual(['org-1', '%hourly%', '%hourly%', MAX_SNAPSHOT_MATCHES]);
  });

  it('takes LIKE wildcards in a word literally', () => {
    expect(containsLikePattern('50%')).toBe('%50\\%%');
    expect(containsLikePattern('late_fee')).toBe('%late\\_fee%');
    expect(containsLikePattern('a\\b')).toBe('%a\\\\b%');
    expect(snapshotMatchSql('org-1', '100%').values[1]).toBe('%100\\%%');
  });

  it('keeps every word at the snapshot cap under the Postgres bind limit', () => {
    expect(MAX_SEARCH_TERMS * MAX_SNAPSHOT_MATCHES).toBeLessThan(32_766);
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
