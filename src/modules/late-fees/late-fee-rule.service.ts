import { Injectable } from '@nestjs/common';
import { AuditAction, AuditTargetType, BillType, ChargeItemSystemKey, LateFeeBasis, Prisma } from '@prisma/client';

import { AuditActor, AuditEventsService } from '../audit-events/audit-events.service';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { ensureSystemChargeItem } from '../charge-items/charge-item.defaults';
import { UpdateLateFeeRuleDTO } from './dto/update-late-fee-rule.dto';

export interface ChargeItemRef {
  id: string;
  name: string;
  billType: BillType;
  isArchived: boolean;
}

export type LateFeeAmountResponse =
  | { kind: 'FIXED'; amount: string }
  | { kind: 'PERCENT'; percent: string };

export type LateFeeRuleResponse =
  | {
      mode: 'OFF';
      graceDays: number;
      fee: LateFeeAmountResponse | null;
      chargeItem: ChargeItemRef | null;
      updatedAt: Date | null;
    }
  | {
      mode: 'ON';
      graceDays: number;
      fee: LateFeeAmountResponse;
      chargeItem: ChargeItemRef;
      updatedAt: Date;
    };

export const LATE_FEE_RULE_DEFAULTS = { graceDays: 5 } as const;

const MISSING_RULE: LateFeeRuleResponse = {
  mode: 'OFF',
  graceDays: LATE_FEE_RULE_DEFAULTS.graceDays,
  fee: null,
  chargeItem: null,
  updatedAt: null,
};

type RuleRow = Prisma.LateFeeRuleGetPayload<{ include: { chargeItem: true } }>;

@Injectable()
export class LateFeeRuleService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditEventsService,
  ) {}

  async getLateFeeRule(): Promise<LateFeeRuleResponse> {
    const row = await this.tenantPrisma.client.lateFeeRule.findUnique({
      where: { organizationId: this.tenantPrisma.organizationId },
      include: { chargeItem: true },
    });
    return row ? this.toLateFeeRuleResponse(row) : MISSING_RULE;
  }

  async updateLateFeeRule(body: UpdateLateFeeRuleDTO, actor: AuditActor | null = null): Promise<LateFeeRuleResponse> {
    const current = await this.getLateFeeRule();
    if (body.mode === 'OFF') {
      const row = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
        const saved = await tx.lateFeeRule.upsert({
          where: { organizationId: this.tenantPrisma.organizationId },
          create: { organizationId: this.tenantPrisma.organizationId, isEnabled: false },
          update: { isEnabled: false },
          include: { chargeItem: true },
        });
        await this.recordRule(tx, actor, current, this.toLateFeeRuleResponse(saved));
        return saved;
      });
      return this.toLateFeeRuleResponse(row);
    }

    // Late fees always post as the system Late fee item; a chargeItemId in the body is ignored.
    const chargeItem = await ensureSystemChargeItem(
      this.tenantPrisma.client,
      this.tenantPrisma.organizationId,
      ChargeItemSystemKey.LATE_FEE,
    );
    const feeColumns =
      body.fee.kind === 'FIXED'
        ? {
            basis: LateFeeBasis.FIXED,
            fixedAmount: new Prisma.Decimal(body.fee.amount),
            percentRate: null,
          }
        : {
            basis: LateFeeBasis.PERCENT,
            fixedAmount: null,
            percentRate: new Prisma.Decimal(body.fee.percent).div(100),
          };

    const row = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      const saved = await tx.lateFeeRule.upsert({
        where: { organizationId: this.tenantPrisma.organizationId },
        create: {
          organizationId: this.tenantPrisma.organizationId,
          isEnabled: true,
          graceDays: body.graceDays,
          chargeItemId: chargeItem.id,
          ...feeColumns,
        },
        update: {
          isEnabled: true,
          graceDays: body.graceDays,
          chargeItemId: chargeItem.id,
          ...feeColumns,
        },
        include: { chargeItem: true },
      });
      await this.recordRule(tx, actor, current, this.toLateFeeRuleResponse(saved));
      return saved;
    });
    return this.toLateFeeRuleResponse(row);
  }

  private async recordRule(
    tx: Prisma.TransactionClient,
    actor: AuditActor | null,
    before: LateFeeRuleResponse,
    after: LateFeeRuleResponse,
  ): Promise<void> {
    await this.audit.record(tx, {
      organizationId: this.tenantPrisma.organizationId,
      action: AuditAction.LATE_FEE_RULE_UPDATED,
      actor,
      target: { type: AuditTargetType.LATE_FEE_RULE, id: this.tenantPrisma.organizationId, label: 'Late fee' },
      propertyId: null,
      before: lateFeeWords(before),
      after: lateFeeWords(after),
    });
  }

  private toLateFeeRuleResponse(row: RuleRow): LateFeeRuleResponse {
    const fee = toFeeResponse(row);
    const chargeItem = row.chargeItem ? toChargeItemRef(row.chargeItem) : null;
    if (row.isEnabled) {
      if (!fee || !chargeItem) {
        throw new Error('Enabled late-fee rule is missing a fee or charge item');
      }
      return {
        mode: 'ON',
        graceDays: row.graceDays,
        fee,
        chargeItem,
        updatedAt: row.updatedAt,
      };
    }
    return {
      mode: 'OFF',
      graceDays: row.graceDays,
      fee,
      chargeItem,
      updatedAt: row.updatedAt,
    };
  }
}

function toChargeItemRef(item: {
  id: string;
  name: string;
  billType: BillType;
  isArchived: boolean;
}): ChargeItemRef {
  return { id: item.id, name: item.name, billType: item.billType, isArchived: item.isArchived };
}

function toFeeResponse(row: {
  basis: LateFeeBasis;
  fixedAmount: Prisma.Decimal | null;
  percentRate: Prisma.Decimal | null;
}): LateFeeAmountResponse | null {
  if (row.basis === LateFeeBasis.FIXED && row.fixedAmount != null) {
    return { kind: 'FIXED', amount: row.fixedAmount.toFixed(2) };
  }
  if (row.basis === LateFeeBasis.PERCENT && row.percentRate != null) {
    return { kind: 'PERCENT', percent: row.percentRate.times(100).toFixed(2) };
  }
  return null;
}

function lateFeeWords(rule: LateFeeRuleResponse): Prisma.InputJsonObject {
  const fee = !rule.fee ? 'None' : rule.fee.kind === 'FIXED' ? rule.fee.amount : `${rule.fee.percent}%`;
  return { mode: rule.mode === 'ON' ? 'On' : 'Off', graceDays: rule.graceDays, fee };
}
