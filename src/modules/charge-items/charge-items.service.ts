import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditAction, AuditTargetType, BillType, ChargeFrequency, ChargeItem, ChargeItemSystemKey, Prisma } from '@prisma/client';

import { changedFields, money } from '../audit-events/audit-display';
import { AuditActor, AuditEventsService } from '../audit-events/audit-events.service';
import { mapPrismaWriteError } from '../../common/utils/prisma-error.util';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { sortLookupRows } from '../../common/utils/lookup-order.util';
import { depositItemRefusal, systemItemLockedMessage } from './charge-item.rules';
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
  /** Payments on its bills are held as a refundable deposit, not counted as revenue. */
  isDeposit: boolean;
  createdAt: Date;
  updatedAt: Date;
}

@Injectable()
export class ChargeItemsService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditEventsService,
  ) {}

  async createChargeItem(body: CreateChargeItemDTO, actor: AuditActor | null = null): Promise<ChargeItemResponse> {
    const name = body.name.trim();
    await this.assertNotSystemName(name);
    const kind = {
      billType: body.billType ?? BillType.OTHER,
      frequency: body.frequency ?? ChargeFrequency.MONTHLY,
      isDeposit: body.isDeposit ?? false,
    };
    assertDepositKind(kind);
    try {
      const chargeItem = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
        const created = await tx.chargeItem.create({
          data: {
            organizationId: this.tenantPrisma.organizationId,
            name,
            defaultAmount: this.toDecimal(body.defaultAmount),
            ...kind,
          },
        });
        await this.audit.record(tx, {
          organizationId: this.tenantPrisma.organizationId,
          action: AuditAction.CHARGE_ITEM_CREATED,
          actor,
          target: { type: AuditTargetType.CHARGE_ITEM, id: created.id, label: created.name },
          propertyId: null,
          after: chargeItemSnapshot(created),
        });
        return created;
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

  async updateChargeItem(id: string, body: UpdateChargeItemDTO, actor: AuditActor | null = null): Promise<ChargeItemResponse> {
    const existing = await this.requireEditable(id);
    const name = body.name?.trim();
    if (name !== undefined) await this.assertNotSystemName(name);
    assertDepositKind({
      billType: body.billType ?? existing.billType,
      frequency: body.frequency ?? existing.frequency,
      isDeposit: body.isDeposit ?? existing.isDeposit,
    });

    try {
      const chargeItem = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
        const updated = await tx.chargeItem.update({
          where: { id },
          data: {
            ...(name !== undefined && { name }),
            ...(body.billType !== undefined && { billType: body.billType }),
            ...(body.defaultAmount !== undefined && { defaultAmount: this.toDecimal(body.defaultAmount) }),
            ...(body.frequency !== undefined && { frequency: body.frequency }),
            ...(body.isDeposit !== undefined && { isDeposit: body.isDeposit }),
          },
        });
        const diff = changedFields({
          name: [existing.name, updated.name],
          amount: [money(existing.defaultAmount), money(updated.defaultAmount)],
          frequency: [frequencyWord(existing.frequency), frequencyWord(updated.frequency)],
          deposit: [depositWord(existing.isDeposit), depositWord(updated.isDeposit)],
        });
        if (diff) {
          await this.audit.record(tx, {
            organizationId: this.tenantPrisma.organizationId,
            action: AuditAction.CHARGE_ITEM_EDITED,
            actor,
            target: { type: AuditTargetType.CHARGE_ITEM, id: updated.id, label: updated.name },
            propertyId: null,
            before: diff.before,
            after: diff.after,
          });
        }
        return updated;
      });
      return this.toChargeItemResponse(chargeItem);
    } catch (error) {
      throw mapPrismaWriteError(error, 'Charge item name already in use');
    }
  }

  async archiveChargeItem(id: string, actor: AuditActor | null = null): Promise<ChargeItemResponse> {
    return this.setArchived(id, true, actor);
  }

  async restoreChargeItem(id: string): Promise<ChargeItemResponse> {
    return this.setArchived(id, false);
  }

  private async setArchived(id: string, isArchived: boolean, actor: AuditActor | null = null): Promise<ChargeItemResponse> {
    const existing = await this.requireEditable(id);

    const chargeItem = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      const updated = await tx.chargeItem.update({
        where: { id },
        data: { isArchived },
      });
      if (isArchived) {
        await this.audit.record(tx, {
          organizationId: this.tenantPrisma.organizationId,
          action: AuditAction.CHARGE_ITEM_ARCHIVED,
          actor,
          target: { type: AuditTargetType.CHARGE_ITEM, id: updated.id, label: existing.name },
          propertyId: null,
          before: { status: 'Active' },
          after: { status: 'Archived' },
        });
      }
      return updated;
    });
    return this.toChargeItemResponse(chargeItem);
  }

  /** Refuses a missing item and a system item, which nobody edits, archives, or restores. */
  private async requireEditable(id: string) {
    const existing = await this.tenantPrisma.client.chargeItem.findFirst({
      where: { id },
      select: { name: true, systemKey: true, defaultAmount: true, frequency: true, billType: true, isDeposit: true },
    });
    if (!existing) throw new NotFoundException('Charge item not found');
    if (existing.systemKey) throw new ConflictException(systemItemLockedMessage({ name: existing.name, systemKey: existing.systemKey }));
    return existing;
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
      isDeposit: chargeItem.isDeposit,
      createdAt: chargeItem.createdAt,
      updatedAt: chargeItem.updatedAt,
    };
  }
}

function frequencyWord(frequency: ChargeFrequency): string {
  return frequency === ChargeFrequency.ONE_TIME ? 'One time' : 'Monthly';
}

function depositWord(isDeposit: boolean): string {
  return isDeposit ? 'Refundable deposit' : 'Not a deposit';
}

function assertDepositKind(item: { billType: BillType; frequency: ChargeFrequency; isDeposit: boolean }): void {
  if (!item.isDeposit) return;
  const refusal = depositItemRefusal(item);
  if (refusal) throw new BadRequestException(refusal);
}

function chargeItemSnapshot(item: ChargeItem): Prisma.InputJsonObject {
  return {
    name: item.name,
    amount: money(item.defaultAmount),
    frequency: frequencyWord(item.frequency),
    ...(item.isDeposit && { deposit: depositWord(item.isDeposit) }),
  };
}
