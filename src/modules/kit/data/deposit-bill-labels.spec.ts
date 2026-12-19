import { BillType, PaymentMethod, Prisma } from '@prisma/client';

import { PropertyScope } from '../../../core/auth/property-scope';
import { fetchOutstandingBills } from '../../reports/receivables.query';
import type { OutstandingBill } from '../../reports/receivables.util';
import { kitBillLabel } from './dataset-format.util';
import { paymentsDataset } from './payments.dataset';
import { residentAccountDataset } from './resident-account.dataset';
import { unpaidBillsDataset } from './unpaid-bills.dataset';

jest.mock('../../reports/receivables.query', () => ({ fetchOutstandingBills: jest.fn() }));

const D = (value: number) => new Prisma.Decimal(value);
const RESIDENT_ID = '5b1e0c2a-8d4f-4e3a-9b7c-1f2e3d4c5b6a';
const outstanding = fetchOutstandingBills as jest.MockedFunction<typeof fetchOutstandingBills>;

function owed(overrides: Partial<OutstandingBill>): OutstandingBill {
  return {
    billId: 'bill-1',
    residentId: 'resident-1',
    residentName: 'Patrick Toledo',
    contactNo: '09170000000',
    leaseId: 'lease-1',
    ownershipId: null,
    unitId: 'unit-1',
    unitNo: '102',
    propertyName: 'Lakeview',
    propertyId: 'prop-1',
    type: BillType.RENT,
    chargeName: null,
    isDeposit: false,
    dueDate: new Date('2026-12-05'),
    amount: D(12000),
    paid: D(0),
    billingPeriod: null,
    notes: null,
    ...overrides,
  };
}

const context = (client: unknown) => ({ client: client as never, organizationId: 'org-1', propertyScope: PropertyScope.ALL });

describe('kitBillLabel', () => {
  it('marks a deposit bill as refundable, whatever its charge name, and labels other bills as before', () => {
    expect(kitBillLabel({ type: BillType.OTHER, chargeName: 'Security Deposit', isDeposit: true })).toBe('Security Deposit (refundable)');
    expect(kitBillLabel({ type: BillType.OTHER, chargeName: null, isDeposit: true })).toBe('Security Deposit (refundable)');
    expect(kitBillLabel({ type: BillType.OTHER, chargeName: 'Key fob', isDeposit: true })).toBe('Key fob (refundable deposit)');
    expect(kitBillLabel({ type: BillType.OTHER, chargeName: 'Repairs', isDeposit: false })).toBe('Repairs');
    expect(kitBillLabel({ type: BillType.RENT, chargeName: null })).toBe('Rent');
  });

  it('never calls a deposit Other Charges', () => {
    expect(kitBillLabel({ type: BillType.OTHER, chargeName: '  ', isDeposit: true })).not.toMatch(/Other/);
  });
});

describe('deposit bills in Kit datasets', () => {
  beforeEach(() => {
    outstanding.mockReset();
  });

  it('unpaid bills name an unpaid deposit as a refundable deposit', async () => {
    outstanding.mockResolvedValue([
      owed({ billId: 'dep-1', type: BillType.OTHER, chargeName: 'Security Deposit', isDeposit: true, amount: D(15000) }),
      owed({ billId: 'rent-1' }),
    ]);

    const read = await unpaidBillsDataset.run(context({}), {}, 25);

    expect(read.rows.map((row) => row.billType).sort()).toEqual(['Rent', 'Security Deposit (refundable)']);
  });

  it("a tenant's payment history names a paid deposit as a refundable deposit", async () => {
    outstanding.mockResolvedValue([]);
    const client = {
      resident: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: RESIDENT_ID,
            firstName: 'Patrick',
            lastName: 'Toledo',
            leases: [
              {
                startDate: new Date('2026-01-01'),
                endDate: new Date('2099-12-31'),
                terminatedAt: null,
                unit: { unitNo: '102', property: { name: 'Lakeview' } },
              },
            ],
          },
        ]),
      },
      payment: {
        findMany: jest.fn().mockResolvedValue([
          {
            amount: D(15000),
            paidOn: new Date('2026-01-02'),
            method: PaymentMethod.CASH,
            destination: null,
            referenceNo: 'AR-2026-000001',
            bill: { type: BillType.OTHER, chargeName: 'Security Deposit', isDeposit: true, dueDate: new Date('2026-01-01') },
          },
        ]),
      },
    };

    const read = await residentAccountDataset.run(context(client), { residentIds: [RESIDENT_ID] }, 25);

    expect(read.rows[0]).toMatchObject({ billType: 'Security Deposit (refundable)', paymentAmount: 15000 });
    expect(client.payment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          bill: { select: expect.objectContaining({ chargeName: true, isDeposit: true }) as object },
        }) as object,
      }),
    );
  });

  it('payments name the charge, and still leave deposits out as not revenue', async () => {
    const client = {
      payment: {
        findMany: jest.fn().mockResolvedValue([
          {
            amount: D(2500),
            paidOn: new Date('2026-12-10'),
            method: PaymentMethod.CASH,
            destination: null,
            referenceNo: null,
            notes: null,
            bill: {
              id: 'bill-7',
              type: BillType.OTHER,
              chargeName: 'Repairs',
              isDeposit: false,
              status: 'PAID',
              amount: D(2500),
              dueDate: new Date('2026-12-01'),
              resident: { id: 'resident-1', firstName: 'Patrick', lastName: 'Toledo' },
              lease: { unit: { unitNo: '102', property: { name: 'Lakeview' } } },
              ownership: null,
            },
          },
        ]),
      },
    };

    const read = await paymentsDataset.run(context(client), { from: '2026-12-01', to: '2026-12-19' }, 25);

    expect(read.rows[0]).toMatchObject({ billType: 'Repairs' });
    const [[{ where }]] = client.payment.findMany.mock.calls as [[{ where: unknown }]];
    expect(JSON.stringify(where)).toContain('"isDeposit":false');
  });
});
