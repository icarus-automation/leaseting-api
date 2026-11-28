import { ConflictException } from '@nestjs/common';
import { BillType, ChargeFrequency, ChargeItemSystemKey } from '@prisma/client';

import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { ChargeItemsService } from './charge-items.service';

describe('ChargeItemsService', () => {
  const client = {
    chargeItem: { findFirst: jest.fn(), create: jest.fn(), update: jest.fn() },
  };
  const prisma = {
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({ ...client, $executeRaw: jest.fn() })),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new ChargeItemsService(
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    prisma as unknown as PrismaService,
    audit as never,
  );

  const row = (overrides: Record<string, unknown> = {}) => ({
    id: 'item-1',
    organizationId: 'org-1',
    name: 'Key Deposit',
    billType: BillType.OTHER,
    defaultAmount: null,
    isArchived: false,
    frequency: ChargeFrequency.ONE_TIME,
    systemKey: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  });
  const lateFee = { name: 'Late fee', systemKey: ChargeItemSystemKey.LATE_FEE };
  const lockedMessage = "Late fee is a system charge item: late fees post as it, so it can't be changed, archived, or created again.";

  beforeEach(() => jest.clearAllMocks());

  describe('createChargeItem', () => {
    it('adds a monthly item unless told otherwise, and says how often it is billed', async () => {
      client.chargeItem.findFirst.mockResolvedValue(null);
      client.chargeItem.create.mockImplementation(({ data }: { data: Record<string, unknown> }) => row(data));

      const monthly = await service.createChargeItem({ name: 'Laundry' });
      const once = await service.createChargeItem({ name: 'Gate card', frequency: ChargeFrequency.ONE_TIME });

      expect(monthly).toMatchObject({ name: 'Laundry', frequency: ChargeFrequency.MONTHLY, isSystem: false });
      expect(once.frequency).toBe(ChargeFrequency.ONE_TIME);
    });

    it('refuses a second Late fee, whatever its letter case', async () => {
      client.chargeItem.findFirst.mockResolvedValue({ name: 'Late fee', systemKey: ChargeItemSystemKey.LATE_FEE });

      await expect(service.createChargeItem({ name: ' late FEE ' })).rejects.toThrow(new ConflictException(lockedMessage));
      expect(client.chargeItem.findFirst).toHaveBeenCalledWith({
        where: { systemKey: { not: null }, name: { equals: 'late FEE', mode: 'insensitive' } },
        select: { name: true, systemKey: true },
      });
      expect(client.chargeItem.create).not.toHaveBeenCalled();
    });
  });

  describe('the system Late fee item', () => {
    beforeEach(() => client.chargeItem.findFirst.mockResolvedValue(lateFee));

    it('cannot be renamed, retyped, or made monthly', async () => {
      await expect(service.updateChargeItem('item-1', { billType: BillType.RENT })).rejects.toThrow(lockedMessage);
      await expect(service.updateChargeItem('item-1', { frequency: ChargeFrequency.MONTHLY })).rejects.toThrow(lockedMessage);
      expect(client.chargeItem.update).not.toHaveBeenCalled();
    });

    it('cannot be archived or restored', async () => {
      await expect(service.archiveChargeItem('item-1')).rejects.toBeInstanceOf(ConflictException);
      await expect(service.restoreChargeItem('item-1')).rejects.toBeInstanceOf(ConflictException);
      expect(client.chargeItem.update).not.toHaveBeenCalled();
    });

    it('is listed as a system item', async () => {
      const listed = { chargeItem: { findMany: jest.fn().mockResolvedValue([row({ name: 'Late fee', systemKey: ChargeItemSystemKey.LATE_FEE })]) } };
      const lister = new ChargeItemsService(
        { client: listed, organizationId: 'org-1' } as unknown as TenantPrismaService,
        {} as PrismaService,
        audit as never,
      );

      expect(await lister.getAllChargeItems()).toEqual([expect.objectContaining({ name: 'Late fee', isSystem: true })]);
    });
  });

  describe('updateChargeItem', () => {
    it('switches an ordinary item between monthly and one-time', async () => {
      client.chargeItem.findFirst.mockResolvedValueOnce({ name: 'Key Deposit', systemKey: null });
      client.chargeItem.update.mockImplementation(({ data }: { data: Record<string, unknown> }) => row(data));

      const result = await service.updateChargeItem('item-1', { frequency: ChargeFrequency.MONTHLY });

      expect(result.frequency).toBe(ChargeFrequency.MONTHLY);
    });

    it('changes only the item when its default amount changes, never a lease or bill', async () => {
      const touched = new Set<string>();
      const models: Record<string, unknown> = { ...client, $executeRaw: jest.fn() };
      const tx = new Proxy(models, {
        get(target, model: string) {
          touched.add(model);
          return target[model];
        },
      });
      prisma.$transaction.mockImplementationOnce(async (fn: (tx: unknown) => Promise<unknown>) => fn(tx));
      client.chargeItem.findFirst.mockResolvedValueOnce({ name: 'Key Deposit', systemKey: null, defaultAmount: null });
      client.chargeItem.update.mockImplementation(({ data }: { data: Record<string, unknown> }) => row(data));

      const result = await service.updateChargeItem('item-1', { defaultAmount: 750 });

      expect(result.defaultAmount).toBe('750.00');
      expect([...touched].filter((model) => model !== '$executeRaw' && !model.startsWith('then'))).toEqual(['chargeItem']);
    });

    it('refuses renaming an item to the Late fee', async () => {
      client.chargeItem.findFirst
        .mockResolvedValueOnce({ name: 'Penalty', systemKey: null })
        .mockResolvedValueOnce({ name: 'Late fee', systemKey: ChargeItemSystemKey.LATE_FEE });

      await expect(service.updateChargeItem('item-1', { name: 'Late fee' })).rejects.toThrow(lockedMessage);
      expect(client.chargeItem.update).not.toHaveBeenCalled();
    });
  });
});
