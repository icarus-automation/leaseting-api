import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { BillType, ChargeFrequency, ChargeItem, ChargeItemSystemKey, Prisma } from '@prisma/client';

import { mapPrismaWriteError } from '../../common/utils/prisma-error.util';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { sortLookupRows } from '../../common/utils/lookup-order.util';
import { systemItemLockedMessage } from './charge-item.rules';
import { CreateChargeItemDTO } from './dto/create-charge-item.dto';
import { UpdateChargeItemDTO } from './dto/update-charge-item.dto';

export interface ChargeItemResponse {
  id: string;
  name: string;
  billType: BillType;
  defaultAmount: string | null;
  isArchived: boolean;
  /** MONTHLY items make up a lease's rent; ONE_TIME items are billed once. */
  frequency: ChargeFrequency;
  /** A system item (Late fee, Security Deposit) is locked and never offered where staff pick charges. */
  isSystem: boolean;
  /** Which system item it is, or null. */
  systemKey: ChargeItemSystemKey | null;
  createdAt: Date;
  updatedAt: Date;
}

@Injectable()
export class ChargeItemsService {
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  async createChargeItem(body: CreateChargeItemDTO): Promise<ChargeItemResponse> {
    const name = body.name.trim();
    await this.assertNotSystemName(name);
    try {
      const chargeItem = await this.tenantPrisma.client.chargeItem.create({
        data: {
          organizationId: this.tenantPrisma.organizationId,
          name,
          billType: body.billType ?? BillType.OTHER,
          defaultAmount: this.toDecimal(body.defaultAmount),
          frequency: body.frequency ?? ChargeFrequency.MONTHLY,
        },
      });
      return this.toChargeItemResponse(chargeItem);
    } catch (error) {
      throw mapPrismaWriteError(error, 'Charge item name already in use');
    }
  }

  async getAllChargeItems(): Promise<ChargeItemResponse[]> {
    const chargeItems = await this.tenantPrisma.client.chargeItem.findMany();
    return sortLookupRows(chargeItems).map((chargeItem) => this.toChargeItemResponse(chargeItem));
  }

  async updateChargeItem(id: string, body: UpdateChargeItemDTO): Promise<ChargeItemResponse> {
    await this.requireEditable(id);
    const name = body.name?.trim();
    if (name !== undefined) await this.assertNotSystemName(name);

    try {
      const chargeItem = await this.tenantPrisma.client.chargeItem.update({
        where: { id },
        data: {
          ...(name !== undefined && { name }),
          ...(body.billType !== undefined && { billType: body.billType }),
          ...(body.defaultAmount !== undefined && { defaultAmount: this.toDecimal(body.defaultAmount) }),
          ...(body.frequency !== undefined && { frequency: body.frequency }),
        },
      });
      return this.toChargeItemResponse(chargeItem);
    } catch (error) {
      throw mapPrismaWriteError(error, 'Charge item name already in use');
    }
  }

  async archiveChargeItem(id: string): Promise<ChargeItemResponse> {
    return this.setArchived(id, true);
  }

  async restoreChargeItem(id: string): Promise<ChargeItemResponse> {
    return this.setArchived(id, false);
  }

  private async setArchived(id: string, isArchived: boolean): Promise<ChargeItemResponse> {
    await this.requireEditable(id);

    const chargeItem = await this.tenantPrisma.client.chargeItem.update({
      where: { id },
      data: { isArchived },
    });
    return this.toChargeItemResponse(chargeItem);
  }

  /** Refuses a missing item and a system item, which nobody edits, archives, or restores. */
  private async requireEditable(id: string): Promise<void> {
    const existing = await this.tenantPrisma.client.chargeItem.findFirst({
      where: { id },
      select: { name: true, systemKey: true },
    });
    if (!existing) throw new NotFoundException('Charge item not found');
    if (existing.systemKey) throw new ConflictException(systemItemLockedMessage({ name: existing.name, systemKey: existing.systemKey }));
  }

  /** A system item's name, in any letter case, cannot be taken by a second item. */
  private async assertNotSystemName(name: string): Promise<void> {
    const systemItem = await this.tenantPrisma.client.chargeItem.findFirst({
      where: { systemKey: { not: null }, name: { equals: name, mode: 'insensitive' } },
      select: { name: true, systemKey: true },
    });
    if (systemItem?.systemKey) {
      throw new ConflictException(systemItemLockedMessage({ name: systemItem.name, systemKey: systemItem.systemKey }));
    }
  }

  private toDecimal(amount: number | null | undefined): Prisma.Decimal | null {
    return amount === null || amount === undefined ? null : new Prisma.Decimal(amount);
  }

  private toChargeItemResponse(chargeItem: ChargeItem): ChargeItemResponse {
    return {
      id: chargeItem.id,
      name: chargeItem.name,
      billType: chargeItem.billType,
      defaultAmount: chargeItem.defaultAmount?.toFixed(2) ?? null,
      isArchived: chargeItem.isArchived,
      frequency: chargeItem.frequency,
      isSystem: chargeItem.systemKey !== null,
      systemKey: chargeItem.systemKey,
      createdAt: chargeItem.createdAt,
      updatedAt: chargeItem.updatedAt,
    };
  }
}
