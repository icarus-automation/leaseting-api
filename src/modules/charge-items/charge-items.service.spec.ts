import { BillType } from '@prisma/client';

import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { ChargeItemsService } from './charge-items.service';

describe('ChargeItemsService.updateChargeItem', () => {
  const client = {
    chargeItem: { findFirst: jest.fn(), update: jest.fn() },
    lateFeeRule: { findFirst: jest.fn() },
  };
  const service = new ChargeItemsService({
    client,
    organizationId: 'org-1',
  } as unknown as TenantPrismaService);

  beforeEach(() => jest.clearAllMocks());

  it('refuses flipping an armed late-fee Post as to RENT', async () => {
    client.chargeItem.findFirst.mockResolvedValue({ id: 'item-1' });
    client.lateFeeRule.findFirst.mockResolvedValue({ id: 'rule-1' });

    await expect(service.updateChargeItem('item-1', { billType: BillType.RENT })).rejects.toThrow(
      'Late fees cannot post as a Rent charge item. Rent generation would skip the month.',
    );
    expect(client.chargeItem.update).not.toHaveBeenCalled();
  });

  it('allows flipping to RENT when no enabled rule points at the item', async () => {
    client.chargeItem.findFirst.mockResolvedValue({ id: 'item-1' });
    client.lateFeeRule.findFirst.mockResolvedValue(null);
    client.chargeItem.update.mockResolvedValue({
      id: 'item-1',
      name: 'Late fee',
      billType: BillType.RENT,
      defaultAmount: null,
      isArchived: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const result = await service.updateChargeItem('item-1', { billType: BillType.RENT });

    expect(result.billType).toBe(BillType.RENT);
    expect(client.chargeItem.update).toHaveBeenCalled();
  });
});
