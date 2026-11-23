import { BadRequestException } from '@nestjs/common';
import { BillType, ChargeFrequency, ChargeItemSystemKey } from '@prisma/client';

import {
  assertMonthlyChargeLines,
  leaseLineRefusal,
  manualBillChargeRefusal,
  resolveOneTimeChargeLines,
} from './charge-item.rules';

describe('lease lines', () => {
  const items = [
    { id: 'rent', name: 'Monthly Rent', frequency: ChargeFrequency.MONTHLY, systemKey: null },
    { id: 'key', name: 'Key Deposit', frequency: ChargeFrequency.ONE_TIME, systemKey: null },
    { id: 'late', name: 'Late fee', frequency: ChargeFrequency.ONE_TIME, systemKey: ChargeItemSystemKey.LATE_FEE },
  ];
  const client = { chargeItem: { findMany: jest.fn().mockResolvedValue(items) } };

  it('accepts monthly items', async () => {
    await expect(
      assertMonthlyChargeLines(client, [{ chargeItemId: 'rent', name: 'Monthly Rent' }, { name: 'Aircon' }]),
    ).resolves.toBeUndefined();
  });

  it('refuses a one-time item, linked or typed by name', async () => {
    const message = 'Key Deposit is a one-time charge. Lease terms are billed every month, so bill it on its own.';

    await expect(assertMonthlyChargeLines(client, [{ chargeItemId: 'key', name: 'Key Deposit' }])).rejects.toThrow(
      new BadRequestException(message),
    );
    await expect(assertMonthlyChargeLines(client, [{ name: ' key deposit ' }])).rejects.toThrow(message);
  });

  it('refuses the system Late fee', async () => {
    await expect(assertMonthlyChargeLines(client, [{ chargeItemId: 'late', name: 'Late fee' }])).rejects.toThrow(
      "Late fee is added by late fees when rent is overdue. It can't be part of a lease's monthly charges.",
    );
  });

  it('refuses a line linked to an item that does not exist', async () => {
    await expect(assertMonthlyChargeLines(client, [{ chargeItemId: 'gone', name: 'Gone' }])).rejects.toThrow(
      'Charge item not found',
    );
  });

  it('says nothing about a monthly item', () => {
    expect(leaseLineRefusal(items[0])).toBeNull();
  });
});

describe('one-time move-in charges', () => {
  const kinds = [
    { id: 'key', name: 'Key Deposit', billType: BillType.OTHER, frequency: ChargeFrequency.ONE_TIME, systemKey: null, isArchived: false },
    { id: 'rent', name: 'Monthly Rent', billType: BillType.RENT, frequency: ChargeFrequency.MONTHLY, systemKey: null, isArchived: false },
    {
      id: 'deposit',
      name: 'Security Deposit',
      billType: BillType.OTHER,
      frequency: ChargeFrequency.ONE_TIME,
      systemKey: ChargeItemSystemKey.SECURITY_DEPOSIT,
      isArchived: false,
    },
    { id: 'old', name: 'Gate card', billType: BillType.OTHER, frequency: ChargeFrequency.ONE_TIME, systemKey: null, isArchived: true },
  ];
  const client = {
    chargeItem: {
      findMany: jest.fn(({ where }: { where: { id: { in: string[] } } }) =>
        Promise.resolve(kinds.filter((kind) => where.id.in.includes(kind.id))),
      ),
    },
  };
  const line = (chargeItemId: string) => ({ chargeItemId, name: 'typed', billType: BillType.RENT, amount: 1000 });

  it('copies the name and bill type from a live one-time item, keeping the amount and description', async () => {
    await expect(
      resolveOneTimeChargeLines(client, [{ ...line('key'), description: ' 2 keys ' }]),
    ).resolves.toEqual([{ chargeItemId: 'key', name: 'Key Deposit', billType: BillType.OTHER, description: '2 keys', amount: 1000 }]);
  });

  it('refuses a monthly item, the Security Deposit, and an archived item', async () => {
    await expect(resolveOneTimeChargeLines(client, [line('rent')])).rejects.toThrow(
      'Monthly Rent is a monthly charge. Add it to lease terms instead.',
    );
    await expect(resolveOneTimeChargeLines(client, [line('deposit')])).rejects.toThrow(
      new BadRequestException('Security Deposit is set in the deposit step of onboarding. Pick another charge.'),
    );
    await expect(resolveOneTimeChargeLines(client, [line('old')])).rejects.toThrow('Gate card is archived.');
  });

  it('lets a manual bill use any live item that is not a system item', () => {
    expect(manualBillChargeRefusal(kinds[0])).toBeNull();
    expect(manualBillChargeRefusal(kinds[1])).toBeNull();
    expect(manualBillChargeRefusal(kinds[2])).toContain('Security Deposit is set in the deposit step');
    expect(manualBillChargeRefusal(kinds[3])).toContain('archived');
  });
});
