import { BillType, ChargeFrequency, ChargeItemSystemKey } from '@prisma/client';

import { ensureDefaultChargeItems, ensureSystemChargeItem } from './charge-item.defaults';

describe('ensureDefaultChargeItems', () => {
  it('gives a new organization the starter catalog with how often each is billed, and both system items', async () => {
    const createMany = jest.fn();
    const findFirst = jest.fn().mockResolvedValueOnce(null).mockResolvedValue({ id: 'system-item' });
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
        expect.objectContaining({ name: 'Monthly parking', billType: BillType.OTHER, frequency: ChargeFrequency.MONTHLY }),
      ]) as unknown,
      skipDuplicates: true,
    });
    const names = (createMany.mock.calls as [[{ data: { name: string }[] }]])[0][0].data.map((item) => item.name);
    expect(names).not.toContain('Other');
    expect(names).not.toContain('Parking');
    expect(findFirst).toHaveBeenCalledWith({ where: { organizationId: 'org-1', systemKey: ChargeItemSystemKey.LATE_FEE } });
    expect(findFirst).toHaveBeenCalledWith({
      where: { organizationId: 'org-1', systemKey: ChargeItemSystemKey.SECURITY_DEPOSIT },
    });
  });

  it('leaves the catalog of an existing organization alone and only ensures its system items', async () => {
    const createMany = jest.fn();
    const upsert = jest.fn();
    const findFirst = jest.fn().mockResolvedValue({ id: 'existing-item' });

    await ensureDefaultChargeItems({ chargeItem: { createMany, findFirst, upsert } } as never, 'org-1');

    expect(findFirst).toHaveBeenCalledWith({ where: { organizationId: 'org-1' }, select: { id: true } });
    expect(createMany).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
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
        isDeposit: true,
      }) as unknown,
      // An adopted item becomes a one-time OTHER refundable deposit.
      update: {
        systemKey: ChargeItemSystemKey.SECURITY_DEPOSIT,
        frequency: ChargeFrequency.ONE_TIME,
        isArchived: false,
        billType: BillType.OTHER,
        isDeposit: true,
      },
    });
  });

  it('never makes the late fee item a deposit', async () => {
    const upsert = jest.fn().mockResolvedValue({ id: 'late-fee' });
    const findFirst = jest.fn().mockResolvedValue(null);

    await ensureSystemChargeItem({ chargeItem: { findFirst, upsert } }, 'org-1', ChargeItemSystemKey.LATE_FEE);

    expect(upsert).toHaveBeenCalledWith({
      where: { organizationId_name: { organizationId: 'org-1', name: 'Late fee' } },
      create: expect.objectContaining({ isDeposit: false }) as unknown,
      update: { systemKey: ChargeItemSystemKey.LATE_FEE, frequency: ChargeFrequency.ONE_TIME, isArchived: false },
    });
  });
});
