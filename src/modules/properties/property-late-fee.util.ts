import { BadRequestException } from '@nestjs/common';
import { LateFeeBasis, Prisma, PropertyMode } from '@prisma/client';

import { LateFeeAmount, policyFromFee, propertyLateFeePolicy, toLateFeeAmount } from '../late-fees/late-fee-policy';

/** The late-fee override fields a property form sends. */
export interface PropertyLateFeeInput {
  lateFeeOverride?: boolean;
  lateFeeGraceDays?: number;
  lateFeeKind?: 'FIXED' | 'PERCENT';
  lateFeeAmount?: number;
  lateFeePercent?: number;
}

const NO_OVERRIDE = {
  lateFeeBasis: null,
  lateFeeGraceDays: null,
  lateFeeFixedAmount: null,
  lateFeePercentRate: null,
} as const;

/**
 * Property columns for the override: set, removed, or left as is when the form leaves
 * lateFeeOverride out. Condo dues follow Settings › Late fees, so a condo takes none.
 */
export function propertyLateFeeColumns(
  input: PropertyLateFeeInput,
  mode: PropertyMode,
): {
  lateFeeBasis?: LateFeeBasis | null;
  lateFeeGraceDays?: number | null;
  lateFeeFixedAmount?: Prisma.Decimal | null;
  lateFeePercentRate?: Prisma.Decimal | null;
} {
  if (input.lateFeeOverride === undefined) return {};
  if (!input.lateFeeOverride) return NO_OVERRIDE;
  if (mode === PropertyMode.CONDO) {
    throw new BadRequestException('Condo dues follow Settings › Late fees. Set late fees there instead.');
  }
  if (input.lateFeeGraceDays === undefined) throw new BadRequestException('Set the late-fee grace period in days.');
  const fee =
    input.lateFeeKind === 'FIXED' && input.lateFeeAmount !== undefined
      ? ({ kind: 'FIXED', amount: input.lateFeeAmount } as const)
      : input.lateFeeKind === 'PERCENT' && input.lateFeePercent !== undefined
        ? ({ kind: 'PERCENT', percent: input.lateFeePercent } as const)
        : null;
  if (!fee) throw new BadRequestException('Set the late fee as a fixed amount or a percentage.');
  const policy = policyFromFee(input.lateFeeGraceDays, fee);
  return {
    lateFeeBasis: policy.basis,
    lateFeeGraceDays: policy.graceDays,
    lateFeeFixedAmount: policy.fixedAmount,
    lateFeePercentRate: policy.percentRate,
  };
}

export function toPropertyLateFeePolicy(property: Parameters<typeof propertyLateFeePolicy>[0]): {
  graceDays: number;
  fee: LateFeeAmount;
} | null {
  const policy = propertyLateFeePolicy(property);
  return policy ? { graceDays: policy.graceDays, fee: toLateFeeAmount(policy) } : null;
}
