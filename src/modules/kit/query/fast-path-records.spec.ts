import { BillStatus, BillType, ChargeItemSystemKey } from '@prisma/client';

import { fastParse } from './fast-path';
import type { GridId, GridReferences } from './grid-query.types';

const references: GridReferences = {
  properties: [
    { id: 'p-1', name: 'Mabini Residences', city: 'Manila' },
    { id: 'p-2', name: 'Rizal Heights', city: 'Quezon City' },
  ],
  charges: [
    { name: 'Late fee', systemKey: ChargeItemSystemKey.LATE_FEE },
    { name: 'Key Deposit', systemKey: null },
    { name: 'Monthly parking', systemKey: null },
  ],
};

const today = new Date('2026-08-24T00:00:00.000Z');

function parse(grid: GridId, text: string) {
  return fastParse(grid, text, references, today);
}

describe('fastParse — charges on bills', () => {
  it('reads "Late fee" as the charge, not as overdue bills', () => {
    expect(parse('bills', 'Late fee')).toEqual({ raw: { charge: 'Late fee' }, residue: [] });
  });

  it('keeps lateness when it is asked for beside the fee', () => {
    expect(parse('bills', 'overdue late fees').raw).toEqual({ charge: 'Late fee', overdue: true });
  });

  it('uses the organization\'s own name for its late fee', () => {
    const renamed: GridReferences = {
      ...references,
      charges: [{ name: 'Penalty charge', systemKey: ChargeItemSystemKey.LATE_FEE }],
    };
    expect(fastParse('bills', 'unpaid late fees', renamed, today).raw).toEqual({
      charge: 'Penalty charge',
      status: BillStatus.UNPAID,
    });
  });

  it('matches any charge item by name, singular or plural', () => {
    expect(parse('bills', 'key deposits').raw).toEqual({ charge: 'Key Deposit' });
  });

  it('reads parking pass bills as their type', () => {
    expect(parse('bills', 'parking pass bills').raw).toEqual({ type: BillType.PARKING_PASS });
  });
});

describe('fastParse — statements of account', () => {
  it('reads an SOA number in any spacing', () => {
    expect(parse('soa', 'soa 2026 12').raw).toEqual({ soaNo: 'SOA-2026-0012' });
  });

  it('reads failed texts and a month', () => {
    expect(parse('soa', 'statements where sms failed in october').raw).toEqual({
      smsStatus: 'FAILED',
      statementFrom: '2026-10-01',
      statementTo: '2026-10-31',
    });
  });

  it('reads not sent before sent', () => {
    expect(parse('soa', 'soas not sent yet').raw).toEqual({ smsStatus: 'NOT_SENT' });
  });

  it('reads a lone name as the tenant', () => {
    expect(parse('soa', 'santos').raw).toEqual({ resident: 'santos' });
  });
});

describe('fastParse — audit log', () => {
  it('reads who, which area and when', () => {
    expect(parse('audit-events', 'lease changes by maria yesterday').raw).toEqual({
      area: 'leases',
      actor: 'maria',
      from: '2026-08-23',
      to: '2026-08-23',
    });
  });

  it('prefers the more specific area', () => {
    expect(parse('audit-events', 'tenant documents this month').raw).toEqual({
      area: 'documents',
      from: '2026-08-01',
      to: '2026-08-31',
    });
  });

  it('reads work orders and maintenance as their own area', () => {
    expect(parse('audit-events', 'work order changes by maria').raw).toEqual({ area: 'maintenance', actor: 'maria' });
    expect(parse('audit-events', 'building notice changes by maria').raw).toEqual({ area: 'announcements', actor: 'maria' });
  });

  it('reads a lone name as what was changed', () => {
    expect(parse('audit-events', 'santos').raw).toEqual({ target: 'santos' });
  });

  it('leaves two loose words for the model, which can tell an actor from a target', () => {
    expect(parse('audit-events', 'what did the admin change on Bello')).toEqual({
      raw: {},
      residue: ['admin', 'bello'],
    });
  });

  it('keeps a parking pass lifecycle event in parking', () => {
    expect(parse('audit-events', 'parking pass ended').raw.area).toBe('parking');
  });
});

describe('fastParse — audit accountability queries', () => {
  it('reads why a parking pass hourly rate is 20 as the hourly rate plan', () => {
    expect(parse('audit-events', 'why the hourly rate of car in parking pass is 20 per hour?')).toEqual({
      raw: { area: 'settings', target: 'hourly rate' },
      residue: [],
    });
  });

  it('reads rate plan changes, including a week', () => {
    expect(parse('audit-events', 'rate plan changes').raw).toEqual({ area: 'settings', target: 'rate plan' });
    expect(parse('audit-events', 'rate plan changes last week')).toEqual({
      raw: { area: 'settings', target: 'rate plan', from: '2026-08-17', to: '2026-08-23' },
      residue: [],
    });
  });

  it('reads voids, including who voided and when', () => {
    expect(parse('audit-events', 'voids').raw).toEqual({ area: 'payments', action: 'PAYMENT_VOIDED' });
    expect(parse('audit-events', 'voided payments by Maria yesterday')).toEqual({
      raw: {
        area: 'payments',
        action: 'PAYMENT_VOIDED',
        actor: 'maria',
        from: '2026-08-23',
        to: '2026-08-23',
      },
      residue: [],
    });
  });

  it('reads role and permission edits', () => {
    expect(parse('audit-events', 'role permission edits')).toEqual({
      raw: { area: 'team', target: 'permission' },
      residue: [],
    });
    expect(parse('audit-events', 'role edits').raw).toEqual({ area: 'team', target: 'role' });
    expect(parse('audit-events', 'permission changes').raw).toEqual({ area: 'team', target: 'permission' });
  });

  it('reads staff actions by name and by date', () => {
    expect(parse('audit-events', 'what did Maria change last week')).toEqual({
      raw: { actor: 'maria', from: '2026-08-17', to: '2026-08-23' },
      residue: [],
    });
    expect(parse('audit-events', 'staff actions by Maria last week')).toEqual({
      raw: { actor: 'maria', from: '2026-08-17', to: '2026-08-23' },
      residue: [],
    });
    expect(parse('audit-events', "Maria's changes yesterday")).toEqual({
      raw: { actor: 'maria', from: '2026-08-23', to: '2026-08-23' },
      residue: [],
    });
    expect(parse('audit-events', 'actions by Maria on August 24')).toEqual({
      raw: { actor: 'maria', from: '2026-08-24', to: '2026-08-24' },
      residue: [],
    });
    expect(parse('audit-events', 'changes by Maria on 24 August 2026').raw).toEqual({
      actor: 'maria',
      from: '2026-08-24',
      to: '2026-08-24',
    });
  });
});

describe('fastParse — work orders', () => {
  it('reads not started as open, before the word started', () => {
    expect(parse('maintenance-requests', 'requests not started in Mabini').raw).toEqual({
      status: 'OPEN',
      property: 'mabini',
    });
  });

  it('reads being fixed as in progress and fixed as resolved', () => {
    expect(parse('maintenance-requests', 'being fixed').raw).toEqual({ status: 'IN_PROGRESS' });
    expect(parse('maintenance-requests', 'fixed today').raw).toEqual({
      status: 'RESOLVED',
      createdFrom: '2026-08-24',
      createdTo: '2026-08-24',
    });
  });

  it('reads cancelled and called off as cancelled', () => {
    expect(parse('maintenance-requests', 'cancelled requests').raw).toEqual({ status: 'CANCELLED' });
    expect(parse('maintenance-requests', 'called off').raw).toEqual({ status: 'CANCELLED' });
  });

  it('reads a lone word as a search of the requests', () => {
    expect(parse('maintenance-requests', 'leak').raw).toEqual({ search: 'leak' });
  });
});

describe('fastParse — payment submissions', () => {
  it('reads the review queue words, bill type, amount and paid-on month', () => {
    expect(parse('payment-submissions', 'pending rent proofs over 5k paid this month').raw).toEqual({
      status: 'PENDING_REVIEW',
      billType: BillType.RENT,
      amountMin: 5000,
      paidFrom: '2026-08-01',
      paidTo: '2026-08-31',
    });
  });

  it('reads a reference number', () => {
    expect(parse('payment-submissions', 'ref no. 4471AB').raw).toEqual({ reference: '4471ab' });
  });

  it('reads a lone word as the tenant search', () => {
    expect(parse('payment-submissions', 'gcash').raw).toEqual({ resident: 'gcash' });
  });
});
