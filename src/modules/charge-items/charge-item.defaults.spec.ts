import { BillType, ChargeFrequency, ChargeItemSystemKey } from '@prisma/client';

import { ensureDefaultChargeItems, ensureSystemChargeItem } from './charge-item.defaults';

describe('ensureDefaultChargeItems', () => {
  it('creates the defaults with how often each is billed and both system items, and is safe to re-run', async () => {
    const createMany = jest.fn();
    const findFirst = jest.fn().mockResolvedValue({ id: 'system-item' });
    await ensureDefaultChargeItems({ chargeItem: { createMany, findFirst, upsert: jest.fn() } } as never, 'org-1');

    expect(createMany).toHaveBeenCalledWith({
      data: expect.arrayContaining([
        expect.objectContaining({
          organizationId: 'org-1',
          name: 'Late fee',
          billType: BillType.OTHER,
          frequency: ChargeFrequency.ONE_TIME,
          systemKey: ChargeItemSystemKey.LATE_FEE,
        }),
        expect.objectContaining({
          name: 'Security Deposit',
          frequency: ChargeFrequency.ONE_TIME,
          systemKey: ChargeItemSystemKey.SECURITY_DEPOSIT,
        }),
        expect.objectContaining({ name: 'Key Deposit', frequency: ChargeFrequency.ONE_TIME }),
        expect.objectContaining({ name: 'Monthly Rent', frequency: ChargeFrequency.MONTHLY }),
      ]) as unknown,
      skipDuplicates: true,
    });
    expect(findFirst).toHaveBeenCalledWith({ where: { organizationId: 'org-1', systemKey: ChargeItemSystemKey.LATE_FEE } });
    expect(findFirst).toHaveBeenCalledWith({
      where: { organizationId: 'org-1', systemKey: ChargeItemSystemKey.SECURITY_DEPOSIT },
    });
  });
});

describe('ensureSystemChargeItem', () => {
  it('returns the existing system item', async () => {
    const upsert = jest.fn();
    const findFirst = jest.fn().mockResolvedValue({ id: 'late-fee' });

    expect(await ensureSystemChargeItem({ chargeItem: { findFirst, upsert } }, 'org-1', ChargeItemSystemKey.LATE_FEE)).toEqual({
      id: 'late-fee',
    });
    expect(upsert).not.toHaveBeenCalled();
  });

  it('makes the item of that name the system item, or creates it', async () => {
    const upsert = jest.fn().mockResolvedValue({ id: 'deposit' });
    const findFirst = jest.fn().mockResolvedValue(null);

    await ensureSystemChargeItem({ chargeItem: { findFirst, upsert } }, 'org-1', ChargeItemSystemKey.SECURITY_DEPOSIT);

    expect(upsert).toHaveBeenCalledWith({
      where: { organizationId_name: { organizationId: 'org-1', name: 'Security Deposit' } },
      create: expect.objectContaining({
        systemKey: ChargeItemSystemKey.SECURITY_DEPOSIT,
        frequency: ChargeFrequency.ONE_TIME,
      }) as unknown,
      update: { systemKey: ChargeItemSystemKey.SECURITY_DEPOSIT, frequency: ChargeFrequency.ONE_TIME, isArchived: false },
    });
  });
});
