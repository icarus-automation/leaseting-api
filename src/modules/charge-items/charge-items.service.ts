import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { BillType, ChargeItem, Prisma } from '@prisma/client';

import { mapPrismaWriteError } from '../../common/utils/prisma-error.util';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { sortLookupRows } from '../../common/utils/lookup-order.util';
import { CreateChargeItemDTO } from './dto/create-charge-item.dto';
import { UpdateChargeItemDTO } from './dto/update-charge-item.dto';

export interface ChargeItemResponse {
  id: string;
  name: string;
  billType: BillType;
  /** Prisma Decimal serialises as a string; null when the item has no default. */
  defaultAmount: string | null;
  isArchived: boolean;
  createdAt: Date;
  updatedAt: Date;
}

@Injectable()
export class ChargeItemsService {
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  async createChargeItem(body: CreateChargeItemDTO): Promise<ChargeItemResponse> {
    try {
      const chargeItem = await this.tenantPrisma.client.chargeItem.create({
        data: {
          organizationId: this.tenantPrisma.organizationId,
          name: body.name.trim(),
          billType: body.billType ?? BillType.OTHER,
          defaultAmount: this.toDecimal(body.defaultAmount),
        },
      });
      return this.toChargeItemResponse(chargeItem);
    } catch (error) {
      throw mapPrismaWriteError(error, 'Charge item name already in use');
    }
  }

  // Full list, unpaginated: an org curates a couple of dozen at most, and both
  // Settings and the wizard pickers want them all (pickers filter archived
  // ones client-side).
  async getAllChargeItems(): Promise<ChargeItemResponse[]> {
    const chargeItems = await this.tenantPrisma.client.chargeItem.findMany();
    return sortLookupRows(chargeItems).map((chargeItem) => this.toChargeItemResponse(chargeItem));
  }

  async updateChargeItem(id: string, body: UpdateChargeItemDTO): Promise<ChargeItemResponse> {
    await this.assertChargeItemExists(id);
    if (body.billType === BillType.RENT) {
      await this.assertNotArmedLateFeePostAs(id);
    }

    try {
      const chargeItem = await this.tenantPrisma.client.chargeItem.update({
        where: { id },
        data: {
          ...(body.name !== undefined && { name: body.name.trim() }),
          ...(body.billType !== undefined && { billType: body.billType }),
          // `null` clears the default; an omitted key leaves it alone.
          ...(body.defaultAmount !== undefined && { defaultAmount: this.toDecimal(body.defaultAmount) }),
        },
      });
      return this.toChargeItemResponse(chargeItem);
    } catch (error) {
      throw mapPrismaWriteError(error, 'Charge item name already in use');
    }
  }

  // Archive instead of delete: charge lines snapshot the name onto the lease
  // and its bills, so a deleted item would still be referenced in history.
  async archiveChargeItem(id: string): Promise<ChargeItemResponse> {
    return this.setArchived(id, true);
  }

  async restoreChargeItem(id: string): Promise<ChargeItemResponse> {
    return this.setArchived(id, false);
  }

  private async setArchived(id: string, isArchived: boolean): Promise<ChargeItemResponse> {
    await this.assertChargeItemExists(id);

    const chargeItem = await this.tenantPrisma.client.chargeItem.update({
      where: { id },
      data: { isArchived },
    });
    return this.toChargeItemResponse(chargeItem);
  }

  private async assertNotArmedLateFeePostAs(id: string): Promise<void> {
    const armed = await this.tenantPrisma.client.lateFeeRule.findFirst({
      where: { chargeItemId: id, isEnabled: true },
      select: { id: true },
    });
    if (armed) {
      throw new BadRequestException(
        'Late fees cannot post as a Rent charge item. Rent generation would skip the month.',
      );
    }
  }

  private async assertChargeItemExists(id: string): Promise<void> {
    const existing = await this.tenantPrisma.client.chargeItem.findFirst({
      where: { id },
      select: { id: true },
    });
    if (!existing) throw new NotFoundException('Charge item not found');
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
      createdAt: chargeItem.createdAt,
      updatedAt: chargeItem.updatedAt,
    };
  }
}
