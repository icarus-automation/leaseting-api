import { BadRequestException, Injectable } from '@nestjs/common';
import { BillType, LateFeeBasis, Prisma } from '@prisma/client';

import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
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
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  // A missing row is a complete answer (off, with defaults). Materialising
  // one on GET would race two first loads and surprise a reader who only
  // opened the page.
  async getLateFeeRule(): Promise<LateFeeRuleResponse> {
    const row = await this.tenantPrisma.client.lateFeeRule.findUnique({
      where: { organizationId: this.tenantPrisma.organizationId },
      include: { chargeItem: true },
    });
    return row ? this.toLateFeeRuleResponse(row) : MISSING_RULE;
  }

  async updateLateFeeRule(body: UpdateLateFeeRuleDTO): Promise<LateFeeRuleResponse> {
    if (body.mode === 'OFF') {
      const row = await this.tenantPrisma.client.lateFeeRule.upsert({
        where: { organizationId: this.tenantPrisma.organizationId },
        create: { organizationId: this.tenantPrisma.organizationId, isEnabled: false },
        update: { isEnabled: false },
        include: { chargeItem: true },
      });
      return this.toLateFeeRuleResponse(row);
    }

    const chargeItem = await this.assertPostableChargeItem(body.chargeItemId);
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

    const row = await this.tenantPrisma.client.lateFeeRule.upsert({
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
    return this.toLateFeeRuleResponse(row);
  }

  private async assertPostableChargeItem(id: string): Promise<ChargeItemRef> {
    const item = await this.tenantPrisma.client.chargeItem.findFirst({
      where: { id },
      select: { id: true, name: true, billType: true, isArchived: true },
    });
    if (!item) throw new BadRequestException('Charge item not found');
    if (item.isArchived) {
      throw new BadRequestException('Pick a live charge item for late fees');
    }
    if (item.billType === BillType.RENT) {
      throw new BadRequestException(
        'Late fees cannot post as a Rent charge item. Rent generation would skip the month.',
      );
    }
    return item;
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
