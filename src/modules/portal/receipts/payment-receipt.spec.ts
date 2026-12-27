import { BillType, PaymentMethod, PaymentSource, Prisma } from '@prisma/client';

import { toPaymentReceipt } from './payment-receipt';
import { receiptLines, type ReceiptPayment } from './payment-receipt-document';
import { renderPaymentReceipt } from './render-payment-receipt';

const organization = {
  name: 'Brickstone Property Management',
  logo: null,
  addressLine: '1 Test Street',
  city: 'Quezon City',
  contactEmail: 'office@example.com',
  contactPhone: '(02) 8123 4567',
};
const bill = {
  id: 'bill-1',
  type: BillType.RENT,
  chargeName: null,
  isDeposit: false,
  billingPeriod: new Date('2026-12-01T00:00:00Z'),
  resident: { firstName: 'Ana', lastName: 'Reyes' },
  lease: { unit: { unitNo: '103', property: { name: 'Brickstone' } } },
  ownership: null,
};

function payment(overrides: Partial<ReceiptPayment> = {}): ReceiptPayment {
  return {
    acknowledgementNo: 'AR-2026-000123',
    amount: new Prisma.Decimal('12500'),
    paidOn: new Date('2026-12-05T00:00:00Z'),
    method: PaymentMethod.ONLINE,
    referenceNo: 'REF 991',
    checkNumber: null,
    checkBank: null,
    destination: null,
    bill: { id: 'bill-1', type: BillType.RENT, isDeposit: false, chargeName: null, label: 'Rent' },
    receipt: toPaymentReceipt(organization, bill),
    ...overrides,
  };
}

describe('payment receipt', () => {
  it('names the charge with its month, the payer, and their unit', () => {
    expect(toPaymentReceipt(organization, bill)).toEqual({
      organization,
      receivedFrom: 'Ana Reyes',
      paidFor: 'Rent · December 2026',
      propertyName: 'Brickstone',
      unitNo: '103',
    });
  });

  it('names an owner’s unit, and a one-off charge without a month', () => {
    const dues = {
      ...bill,
      chargeName: 'Move-in fee',
      billingPeriod: null,
      lease: null,
      ownership: { unit: { unitNo: '8B', property: { name: 'Tower A' } } },
    };

    expect(toPaymentReceipt(organization, dues)).toMatchObject({
      paidFor: 'Move-in fee',
      propertyName: 'Tower A',
      unitNo: '8B',
    });
  });

  it('lists only the lines that have something to say', () => {
    expect(receiptLines(payment()).map(({ label, value }) => `${label}: ${value}`)).toEqual([
      'Received from: Ana Reyes',
      'Residence: Brickstone · Unit 103',
      'Payment for: Rent · December 2026',
      'Date paid: Dec 5, 2026',
      'Method: Online',
      'Reference no.: REF 991',
    ]);
  });

  it('says when the payment was a refundable deposit', () => {
    const deposit = payment();
    deposit.bill.isDeposit = true;

    expect(receiptLines(deposit)).toContainEqual({
      label: 'Payment for',
      value: 'Rent · December 2026 (refundable deposit)',
    });
  });

  it('renders a one-page PDF', async () => {
    const pdf = await renderPaymentReceipt(payment({ source: PaymentSource.STAFF } as Partial<ReceiptPayment>));

    expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(pdf.toString('latin1').match(/\/Type \/Page\b/g)).toHaveLength(1);
  }, 60_000);
});
