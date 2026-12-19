import { BillType, DepositTransactionType, Prisma } from '@prisma/client';

import { PropertyScope } from '../../../core/auth/property-scope';
import { limitedTo } from '../../../core/auth/property-scope.fixture';
import { canReadDataset } from './dataset-catalog';
import { depositsDataset, historyText } from './deposits.dataset';
import { DEPOSITS_ACCESS_DENIED, accessDeniedReply } from './kit-data.service';

const D = (value: number) => new Prisma.Decimal(value);

type Movement = Parameters<typeof historyText>[0][number];

function movement(
  type: DepositTransactionType,
  amount: number,
  occurredOn: string,
  extra: Partial<Pick<Movement, 'note' | 'bill'>> & { reversedType?: DepositTransactionType; voided?: boolean } = {},
): Movement {
  return {
    type,
    amount: D(amount),
    occurredOn: new Date(occurredOn),
    note: extra.note ?? null,
    bill: extra.bill ?? null,
    reversedTransaction: extra.reversedType ? { type: extra.reversedType } : null,
    reversal: extra.voided ? { id: 'void-1' } : null,
  };
}

function lease(overrides: Record<string, unknown> = {}) {
  return {
    id: 'lease-1',
    startDate: new Date('2025-01-01'),
    endDate: new Date('2025-12-31'),
    terminatedAt: new Date('2025-11-15'),
    resident: { id: 'resident-1', firstName: 'Patrick', lastName: 'Toledo' },
    unit: { unitNo: '102', property: { name: 'Lakeview' } },
    depositLedger: {
      heldBalance: D(4500),
      transactions: [
        movement(DepositTransactionType.APPLY_TO_BILL, 10500, '2025-11-20', {
          bill: { type: BillType.RENT, chargeName: null },
        }),
        movement(DepositTransactionType.HOLD, 15000, '2025-01-02', {
          bill: { type: BillType.OTHER, chargeName: 'Security Deposit' },
        }),
      ],
    },
    bills: [],
    ...overrides,
  };
}

const run = (client: unknown, params: unknown = {}, propertyScope: PropertyScope = PropertyScope.ALL) =>
  depositsDataset.run({ client: client as never, organizationId: 'org-1', propertyScope }, params, 25);

describe('depositsDataset', () => {
  it('needs View payments, and says so in plain words when it is missing', () => {
    expect(depositsDataset.permission).toBe('payments:view');
    expect(canReadDataset('deposits', ['payments:view'])).toBe(true);
    expect(canReadDataset('deposits', ['leases:view', 'bills:view'])).toBe(false);
    expect(accessDeniedReply('deposits')).toBe(DEPOSITS_ACCESS_DENIED);
    expect(DEPOSITS_ACCESS_DENIED).toMatch(/View payments/);
  });

  it('shows a terminated lease still holding money: received, applied, held now and its history', async () => {
    const client = { lease: { findMany: jest.fn().mockResolvedValue([lease()]) } };

    const read = await run(client);

    expect(read.rows).toEqual([
      expect.objectContaining({
        residentName: 'Patrick Toledo',
        propertyName: 'Lakeview',
        unitNo: '102',
        leaseStatus: 'Terminated',
        leaseEnd: new Date('2025-11-15'),
        received: 15000,
        appliedToBills: 10500,
        refunded: 0,
        heldNow: 4500,
        pendingDeposit: 0,
        lastActivityOn: new Date('2025-11-20'),
      }),
    ]);
    expect(read.rows[0].history).toBe('Nov 20, 2025: applied ₱10,500.00 to Rent; Jan 2, 2025: received ₱15,000.00');
    expect(read.applied).toEqual(['current and past leases']);

    // Ended and terminated leases are in by default: no date or status filter narrows them out.
    const [[{ where }]] = client.lease.findMany.mock.calls as [[{ where: Prisma.LeaseWhereInput }]];
    expect(JSON.stringify(where)).not.toMatch(/terminatedAt|endDate/);
    expect(where).toMatchObject({ organizationId: 'org-1' });
  });

  it('counts a deposit billed but not paid as still owed, not held', async () => {
    const client = {
      lease: {
        findMany: jest.fn().mockResolvedValue([
          lease({
            terminatedAt: null,
            endDate: new Date('2099-12-31'),
            depositLedger: null,
            bills: [{ amount: D(15000), payments: [{ amount: D(5000) }] }],
          }),
        ]),
      },
    };

    const [row] = (await run(client)).rows;

    expect(row).toMatchObject({ leaseStatus: 'Active', received: 0, heldNow: 0, pendingDeposit: 10000, history: null });
  });

  it('keeps a limited member to their properties and filters by unit, status and money held', async () => {
    const client = { lease: { findMany: jest.fn().mockResolvedValue([]) } };

    const read = await run(client, { unit: 'Unit 102', status: 'ended', heldOnly: true }, limitedTo('prop-1'));

    const [[{ where }]] = client.lease.findMany.mock.calls as [[{ where: Prisma.LeaseWhereInput }]];
    const text = JSON.stringify(where);
    expect(text).toContain('prop-1');
    expect(text).toContain('"unitNo":{"equals":"102","mode":"insensitive"}');
    expect(text).toContain('"heldBalance":{"gt":0}');
    expect(text).toContain('terminatedAt');
    expect(read.applied).toEqual(['leases that have ended or been terminated', 'still holding a deposit only', 'unit Unit 102']);
  });

  it('sorts leases holding the most first', async () => {
    const held = (id: string, unitNo: string, amount: number) =>
      lease({ id, unit: { unitNo, property: { name: 'Lakeview' } }, depositLedger: { heldBalance: D(amount), transactions: [] } });
    const client = {
      lease: { findMany: jest.fn().mockResolvedValue([held('a', '101', 0), held('b', '104', 8000), held('c', '103', 12000)]) },
    };

    const read = await run(client);

    expect(read.rows.map((row) => row.unitNo)).toEqual(['103', '104', '101']);
  });
});

describe('historyText', () => {
  it('says what each movement did, marks voided ones, and folds what is past the limit', () => {
    const movements = [
      movement(DepositTransactionType.REVERSAL, 2000, '2026-12-12', { reversedType: DepositTransactionType.APPLY_TO_BILL }),
      movement(DepositTransactionType.APPLY_TO_BILL, 2000, '2026-12-10', { voided: true }),
      movement(DepositTransactionType.REFUND, 3000, '2026-12-05', { note: '  Move-out\nrefund  ' }),
      ...Array.from({ length: 7 }, () => movement(DepositTransactionType.HOLD, 1000, '2026-01-02')),
    ];

    const text = historyText(movements);

    expect(text).toMatch(/^Dec 12, 2026: application of ₱2,000.00 voided, back in the deposit; /);
    expect(text).toContain('Dec 10, 2026: applied ₱2,000.00 to a bill (later voided)');
    expect(text).toContain('Dec 5, 2026: refunded ₱3,000.00 (Move-out refund)');
    expect(text).toMatch(/; 2 earlier$/);
    expect(historyText([])).toBeNull();
  });
});
