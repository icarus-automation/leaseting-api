import { BadRequestException, ConflictException } from '@nestjs/common';
import { LateFeeBasis, LateFeePolicySource, Prisma } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { FixedLateFeeDTO, PercentLateFeeDTO } from './dto/update-late-fee-rule.dto';

/**
 * Late-fee policies by level: Settings › Late fees is the organization default, a property
 * may override it, and each lease locks a copy (its snapshot) of the policy it uses.
 * Automatic late fees post only on leases that opted in, from that lease's snapshot, so
 * later changes to a default never change what a signed lease charges.
 */

/** How long after the due date, and how much. percentRate is a fraction (0.05 = 5%). */
export interface LateFeePolicy {
  graceDays: number;
  basis: LateFeeBasis;
  fixedAmount: Prisma.Decimal | null;
  percentRate: Prisma.Decimal | null;
}

export interface SourcedLateFeePolicy extends LateFeePolicy {
  source: LateFeePolicySource;
}

/** The fee as people enter it: a peso amount, or a percent of the unpaid rent. */
export type LateFeeAmount = { kind: 'FIXED'; amount: string } | { kind: 'PERCENT'; percent: string };

export interface LateFeePolicyResponse {
  source: LateFeePolicySource;
  graceDays: number;
  fee: LateFeeAmount;
}

/** The legal confirmation staff give when they turn automatic late fees on for a lease. */
export const LATE_FEE_LEGAL_CONFIRMATION =
  'Confirm that this late-fee policy matches the signed lease agreement and applicable Philippine laws and regulations.';

export const LATE_FEE_FEE_REQUIRED = 'Pick a fixed amount or a percentage.';

const PROPERTY_LATE_FEE_SELECT = {
  lateFeeBasis: true,
  lateFeeGraceDays: true,
  lateFeeFixedAmount: true,
  lateFeePercentRate: true,
} satisfies Prisma.PropertySelect;

/** A property's override, or null when it uses the organization default. */
export function propertyLateFeePolicy(property: {
  lateFeeBasis: LateFeeBasis | null;
  lateFeeGraceDays: number | null;
  lateFeeFixedAmount: Prisma.Decimal | null;
  lateFeePercentRate: Prisma.Decimal | null;
}): LateFeePolicy | null {
  if (!property.lateFeeBasis || property.lateFeeGraceDays === null) return null;
  return {
    graceDays: property.lateFeeGraceDays,
    basis: property.lateFeeBasis,
    fixedAmount: property.lateFeeFixedAmount,
    percentRate: property.lateFeePercentRate,
  };
}

/** A request's tenant client or a transaction: both read the property and the organization's rule. */
export interface LateFeePolicyClient {
  property: { findFirst(args: Prisma.PropertyFindFirstArgs): PromiseLike<unknown> };
  lateFeeRule: { findFirst(args: Prisma.LateFeeRuleFindFirstArgs): PromiseLike<unknown> };
}

type OrgRuleRow = Pick<LateFeePolicy, 'graceDays' | 'basis' | 'fixedAmount' | 'percentRate'> & { isEnabled: boolean };

/**
 * The default a lease on this property starts from: the property's override, else the
 * organization's policy while it is on, else none.
 */
export async function defaultLateFeePolicy(
  client: LateFeePolicyClient,
  propertyId: string,
): Promise<SourcedLateFeePolicy | null> {
  const property = (await client.property.findFirst({
    where: { id: propertyId },
    select: PROPERTY_LATE_FEE_SELECT,
  })) as Parameters<typeof propertyLateFeePolicy>[0] | null;
  const override = property ? propertyLateFeePolicy(property) : null;
  if (override) return { source: LateFeePolicySource.PROPERTY_DEFAULT, ...override };

  const rule = (await client.lateFeeRule.findFirst({
    select: { isEnabled: true, graceDays: true, basis: true, fixedAmount: true, percentRate: true },
  })) as OrgRuleRow | null;
  if (!rule?.isEnabled) return null;
  return {
    source: LateFeePolicySource.ORG_DEFAULT,
    graceDays: rule.graceDays,
    basis: rule.basis,
    fixedAmount: rule.basis === LateFeeBasis.FIXED ? rule.fixedAmount : null,
    percentRate: rule.basis === LateFeeBasis.PERCENT ? rule.percentRate : null,
  };
}

/** Lease columns holding a policy snapshot, with automatic late fees on or off. */
export function leaseLateFeeColumns(policy: SourcedLateFeePolicy | null, enabled: boolean, at: Date = new Date()) {
  if (!policy) {
    return {
      autoLateFeesEnabled: false,
      lateFeeSource: null,
      lateFeeGraceDays: null,
      lateFeeBasis: null,
      lateFeeFixedAmount: null,
      lateFeePercentRate: null,
      lateFeePolicyAt: null,
    };
  }
  return {
    autoLateFeesEnabled: enabled,
    lateFeeSource: policy.source,
    lateFeeGraceDays: policy.graceDays,
    lateFeeBasis: policy.basis,
    lateFeeFixedAmount: policy.basis === LateFeeBasis.FIXED ? policy.fixedAmount : null,
    lateFeePercentRate: policy.basis === LateFeeBasis.PERCENT ? policy.percentRate : null,
    lateFeePolicyAt: at,
  };
}

export interface LeaseLateFeeColumns {
  lateFeeSource: LateFeePolicySource | null;
  lateFeeGraceDays: number | null;
  lateFeeBasis: LateFeeBasis | null;
  lateFeeFixedAmount: Prisma.Decimal | null;
  lateFeePercentRate: Prisma.Decimal | null;
}

/** The snapshot locked on a lease, or null when it has none. */
export function leaseLateFeePolicy(lease: LeaseLateFeeColumns): SourcedLateFeePolicy | null {
  if (!lease.lateFeeSource || !lease.lateFeeBasis || lease.lateFeeGraceDays === null) return null;
  return {
    source: lease.lateFeeSource,
    graceDays: lease.lateFeeGraceDays,
    basis: lease.lateFeeBasis,
    fixedAmount: lease.lateFeeFixedAmount,
    percentRate: lease.lateFeePercentRate,
  };
}

export function toLateFeeAmount(policy: LateFeePolicy): LateFeeAmount {
  if (policy.basis === LateFeeBasis.FIXED) {
    return { kind: 'FIXED', amount: (policy.fixedAmount ?? new Prisma.Decimal(0)).toFixed(2) };
  }
  return { kind: 'PERCENT', percent: (policy.percentRate ?? new Prisma.Decimal(0)).times(100).toFixed(2) };
}

export function toLateFeePolicyResponse(policy: SourcedLateFeePolicy | null): LateFeePolicyResponse | null {
  if (!policy) return null;
  return { source: policy.source, graceDays: policy.graceDays, fee: toLateFeeAmount(policy) };
}

/** Whether two policies charge the same, from the same source. Compared field by field: JSON storage reorders keys. */
export function sameLateFeePolicy(a: LateFeePolicyResponse | null, b: LateFeePolicyResponse | null): boolean {
  if (!a || !b) return a === b;
  const feeValue = (fee: LateFeeAmount) => (fee.kind === 'FIXED' ? fee.amount : fee.percent);
  return (
    a.source === b.source &&
    a.graceDays === b.graceDays &&
    a.fee.kind === b.fee.kind &&
    feeValue(a.fee) === feeValue(b.fee)
  );
}

/** A policy from a fee people entered. Percent arrives as 5 for 5% and is stored as 0.05. */
export function policyFromFee(graceDays: number, fee: FixedLateFeeDTO | PercentLateFeeDTO): LateFeePolicy {
  return fee.kind === 'FIXED'
    ? { graceDays, basis: LateFeeBasis.FIXED, fixedAmount: new Prisma.Decimal(fee.amount), percentRate: null }
    : { graceDays, basis: LateFeeBasis.PERCENT, fixedAmount: null, percentRate: new Prisma.Decimal(fee.percent).div(100) };
}

/** Validates a fee object as FIXED { amount } or PERCENT { percent }, as Settings › Late fees takes it. */
export async function parseLateFeeAmount(value: unknown): Promise<FixedLateFeeDTO | PercentLateFeeDTO> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new BadRequestException(LATE_FEE_FEE_REQUIRED);
  const kind = (value as Record<string, unknown>).kind;
  const cls = kind === 'FIXED' ? FixedLateFeeDTO : kind === 'PERCENT' ? PercentLateFeeDTO : null;
  if (!cls) throw new BadRequestException(LATE_FEE_FEE_REQUIRED);
  const instance = plainToInstance<FixedLateFeeDTO | PercentLateFeeDTO, object>(cls, value);
  const errors = await validate(instance, { whitelist: true, forbidNonWhitelisted: true });
  const message = errors[0]?.constraints ? Object.values(errors[0].constraints)[0] : null;
  if (errors.length > 0) throw new BadRequestException(message ?? LATE_FEE_FEE_REQUIRED);
  return instance;
}

/** What staff chose for a lease: its current default, or a custom policy. */
export interface LeaseLateFeeChoice {
  enabled: boolean;
  policy?: 'DEFAULT' | 'CUSTOM';
  graceDays?: number;
  fee?: unknown;
  confirmLegal?: boolean;
}

/**
 * Turns a choice into the policy to lock on the lease. Turning late fees on needs the
 * legal confirmation and a policy; there is no default to fall back to when the property
 * has no override and Settings › Late fees is off.
 */
export async function resolveLeaseLateFeeChoice(
  tx: LateFeePolicyClient,
  propertyId: string,
  choice: LeaseLateFeeChoice,
): Promise<SourcedLateFeePolicy | null> {
  if (choice.enabled && choice.confirmLegal !== true) throw new BadRequestException(LATE_FEE_LEGAL_CONFIRMATION);
  if (!choice.policy) {
    if (choice.enabled) throw new BadRequestException('Pick the default policy or set a custom one.');
    return null;
  }
  if (choice.policy === 'DEFAULT') {
    const policy = await defaultLateFeePolicy(tx, propertyId);
    if (!policy) {
      throw new ConflictException(
        'This property has no default late-fee policy. Set one on the property or in Settings › Late fees, or use a custom policy.',
      );
    }
    return policy;
  }
  if (choice.graceDays === undefined) throw new BadRequestException('Set the grace period in days.');
  const fee = await parseLateFeeAmount(choice.fee);
  return { source: LateFeePolicySource.CUSTOM, ...policyFromFee(choice.graceDays, fee) };
}

const SOURCE_WORDS: Record<LateFeePolicySource, string> = {
  [LateFeePolicySource.ORG_DEFAULT]: 'Organization default',
  [LateFeePolicySource.PROPERTY_DEFAULT]: 'Property default',
  [LateFeePolicySource.CUSTOM]: 'Custom',
};

/** A policy in words, for the audit log. */
export function lateFeePolicyWords(policy: LateFeePolicy | null): string {
  if (!policy) return 'None';
  const fee = toLateFeeAmount(policy);
  const amount = fee.kind === 'FIXED' ? fee.amount : `${fee.percent}% of unpaid rent`;
  return `${amount} after ${policy.graceDays} day${policy.graceDays === 1 ? '' : 's'}`;
}

export function lateFeeSourceWord(source: LateFeePolicySource | null): string {
  return source ? SOURCE_WORDS[source] : 'None';
}
