import { BillType, LateFeeBasis, Prisma } from '@prisma/client';

import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { LateFeeRuleService } from './late-fee-rule.service';

describe('LateFeeRuleService', () => {
  const client = {
    lateFeeRule: { findUnique: jest.fn(), upsert: jest.fn() },
    chargeItem: { findFirst: jest.fn(), upsert: jest.fn() },
  };
  const prisma = {
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({ ...client, $executeRaw: jest.fn() })),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new LateFeeRuleService(
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    prisma as unknown as PrismaService,
    audit as never,
  );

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

  it('always posts as the system Late fee item, whatever chargeItemId says', async () => {
    client.chargeItem.findFirst.mockResolvedValue({ id: 'late-fee', name: 'Late fee', billType: BillType.OTHER, isArchived: false });
    client.lateFeeRule.upsert.mockResolvedValue({
      isEnabled: true,
      graceDays: 5,
      basis: LateFeeBasis.FIXED,
      fixedAmount: new Prisma.Decimal(500),
      percentRate: null,
      updatedAt: new Date('2026-07-15'),
      chargeItem: { id: 'late-fee', name: 'Late fee', billType: BillType.OTHER, isArchived: false },
    });

    await service.updateLateFeeRule({ mode: 'ON', graceDays: 5, chargeItemId: 'monthly-rent', fee: { kind: 'FIXED', amount: 500 } });

    expect(client.chargeItem.findFirst).toHaveBeenCalledWith({ where: { organizationId: 'org-1', systemKey: 'LATE_FEE' } });
    const [[upserted]] = client.lateFeeRule.upsert.mock.calls as [[{ create: { chargeItemId: string } }]];
    expect(upserted.create.chargeItemId).toBe('late-fee');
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
