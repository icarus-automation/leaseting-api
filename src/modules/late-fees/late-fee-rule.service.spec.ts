import { BillType, LateFeeBasis, Prisma } from '@prisma/client';

import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { LateFeeRuleService } from './late-fee-rule.service';

describe('LateFeeRuleService', () => {
  const client = {
    lateFeeRule: { findUnique: jest.fn(), upsert: jest.fn() },
    chargeItem: { findFirst: jest.fn() },
  };
  const service = new LateFeeRuleService({
    client,
    organizationId: 'org-1',
  } as unknown as TenantPrismaService);

  beforeEach(() => jest.clearAllMocks());

  it('returns defaults without inserting when the org has no row', async () => {
    client.lateFeeRule.findUnique.mockResolvedValue(null);

    const result = await service.getLateFeeRule();

    expect(result).toEqual({
      mode: 'OFF',
      graceDays: 5,
      fee: null,
      chargeItem: null,
      updatedAt: null,
    });
    expect(client.lateFeeRule.upsert).not.toHaveBeenCalled();
  });

  it('refuses a RENT-typed Post as', async () => {
    client.chargeItem.findFirst.mockResolvedValue({
      id: 'item-1',
      name: 'Monthly Rent',
      billType: BillType.RENT,
      isArchived: false,
    });

    await expect(
      service.updateLateFeeRule({
        mode: 'ON',
        graceDays: 5,
        chargeItemId: 'item-1',
        fee: { kind: 'FIXED', amount: 500 },
      }),
    ).rejects.toThrow('Late fees cannot post as a Rent charge item. Rent generation would skip the month.');
    expect(client.lateFeeRule.upsert).not.toHaveBeenCalled();
  });

  it('stores percent as a fraction and reads it back as whole percent', async () => {
    client.chargeItem.findFirst.mockResolvedValue({
      id: 'item-2',
      name: 'Late fee',
      billType: BillType.OTHER,
      isArchived: false,
    });
    client.lateFeeRule.upsert.mockResolvedValue({
      isEnabled: true,
      graceDays: 5,
      basis: LateFeeBasis.PERCENT,
      fixedAmount: null,
      percentRate: new Prisma.Decimal('0.0500'),
      updatedAt: new Date('2026-07-15'),
      chargeItem: {
        id: 'item-2',
        name: 'Late fee',
        billType: BillType.OTHER,
        isArchived: false,
      },
    });

    const result = await service.updateLateFeeRule({
      mode: 'ON',
      graceDays: 5,
      chargeItemId: 'item-2',
      fee: { kind: 'PERCENT', percent: 5 },
    });

    const [[upserted]] = client.lateFeeRule.upsert.mock.calls as [
      [{ create: { percentRate: Prisma.Decimal; fixedAmount: null; isEnabled: boolean } }],
    ];
    expect(upserted.create.isEnabled).toBe(true);
    expect(upserted.create.fixedAmount).toBeNull();
    expect(upserted.create.percentRate.toString()).toBe('0.05');
    expect(result).toMatchObject({
      mode: 'ON',
      fee: { kind: 'PERCENT', percent: '5.00' },
      chargeItem: { id: 'item-2', name: 'Late fee' },
    });
  });
});
