import { BadRequestException, ConflictException } from '@nestjs/common';
import { LateFeeBasis, LateFeePolicySource, Prisma } from '@prisma/client';

import {
  LATE_FEE_LEGAL_CONFIRMATION,
  defaultLateFeePolicy,
  lateFeePolicyWords,
  leaseLateFeeColumns,
  resolveLeaseLateFeeChoice,
} from './late-fee-policy';

const D = (value: string) => new Prisma.Decimal(value);

const client = (property: Record<string, unknown> | null, rule: Record<string, unknown> | null) =>
  ({
    property: { findFirst: jest.fn().mockResolvedValue(property) },
    lateFeeRule: { findFirst: jest.fn().mockResolvedValue(rule) },
  }) as never;

const noOverride = { lateFeeBasis: null, lateFeeGraceDays: null, lateFeeFixedAmount: null, lateFeePercentRate: null };
const propertyOverride = { lateFeeBasis: LateFeeBasis.FIXED, lateFeeGraceDays: 7, lateFeeFixedAmount: D('800'), lateFeePercentRate: null };
const orgOn = { isEnabled: true, graceDays: 5, basis: LateFeeBasis.PERCENT, fixedAmount: D('500'), percentRate: D('0.05') };

describe('defaultLateFeePolicy', () => {
  it("uses the property's override first", async () => {
    await expect(defaultLateFeePolicy(client(propertyOverride, orgOn), 'p1')).resolves.toMatchObject({
      source: LateFeePolicySource.PROPERTY_DEFAULT,
      graceDays: 7,
      basis: LateFeeBasis.FIXED,
      fixedAmount: D('800'),
    });
  });

  it('falls back to Settings › Late fees while it is on, keeping only the active fee', async () => {
    await expect(defaultLateFeePolicy(client(noOverride, orgOn), 'p1')).resolves.toEqual({
      source: LateFeePolicySource.ORG_DEFAULT,
      graceDays: 5,
      basis: LateFeeBasis.PERCENT,
      fixedAmount: null,
      percentRate: D('0.05'),
    });
  });

  it('has no default when the property has none and the organization turned late fees off', async () => {
    await expect(defaultLateFeePolicy(client(noOverride, { ...orgOn, isEnabled: false }), 'p1')).resolves.toBeNull();
    await expect(defaultLateFeePolicy(client(noOverride, null), 'p1')).resolves.toBeNull();
  });
});

describe('resolveLeaseLateFeeChoice', () => {
  it('needs the legal confirmation to turn late fees on', async () => {
    await expect(
      resolveLeaseLateFeeChoice(client(noOverride, orgOn), 'p1', { enabled: true, policy: 'DEFAULT' }),
    ).rejects.toThrow(new BadRequestException(LATE_FEE_LEGAL_CONFIRMATION));
  });

  it('locks the current default', async () => {
    await expect(
      resolveLeaseLateFeeChoice(client(propertyOverride, orgOn), 'p1', { enabled: true, policy: 'DEFAULT', confirmLegal: true }),
    ).resolves.toMatchObject({ source: LateFeePolicySource.PROPERTY_DEFAULT, graceDays: 7 });
  });

  it('refuses the default when there is none', async () => {
    await expect(
      resolveLeaseLateFeeChoice(client(noOverride, null), 'p1', { enabled: true, policy: 'DEFAULT', confirmLegal: true }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('takes a custom policy, storing a percent as a fraction', async () => {
    await expect(
      resolveLeaseLateFeeChoice(client(noOverride, null), 'p1', {
        enabled: true,
        policy: 'CUSTOM',
        graceDays: 3,
        fee: { kind: 'PERCENT', percent: 2.5 },
        confirmLegal: true,
      }),
    ).resolves.toEqual({
      source: LateFeePolicySource.CUSTOM,
      graceDays: 3,
      basis: LateFeeBasis.PERCENT,
      fixedAmount: null,
      percentRate: D('0.025'),
    });
  });

  it('refuses a custom policy without a grace period or a valid fee', async () => {
    const base = { enabled: true, policy: 'CUSTOM' as const, confirmLegal: true };
    await expect(resolveLeaseLateFeeChoice(client(noOverride, null), 'p1', { ...base, fee: { kind: 'FIXED', amount: 100 } })).rejects.toThrow(
      'Set the grace period in days.',
    );
    await expect(resolveLeaseLateFeeChoice(client(noOverride, null), 'p1', { ...base, graceDays: 3, fee: { kind: 'FIXED', amount: 0 } })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(resolveLeaseLateFeeChoice(client(noOverride, null), 'p1', { ...base, graceDays: 3, fee: { kind: 'DAILY' } })).rejects.toThrow(
      'Pick a fixed amount or a percentage.',
    );
  });

  it('turns late fees off without touching the locked policy', async () => {
    await expect(resolveLeaseLateFeeChoice(client(noOverride, null), 'p1', { enabled: false })).resolves.toBeNull();
  });
});

describe('leaseLateFeeColumns', () => {
  it('locks a whole policy, or clears it and stays off when there is none', () => {
    const at = new Date('2026-12-03T00:00:00Z');
    expect(
      leaseLateFeeColumns({ source: LateFeePolicySource.CUSTOM, graceDays: 3, basis: LateFeeBasis.FIXED, fixedAmount: D('500'), percentRate: D('0.1') }, true, at),
    ).toEqual({
      autoLateFeesEnabled: true,
      lateFeeSource: LateFeePolicySource.CUSTOM,
      lateFeeGraceDays: 3,
      lateFeeBasis: LateFeeBasis.FIXED,
      lateFeeFixedAmount: D('500'),
      lateFeePercentRate: null,
      lateFeePolicyAt: at,
    });
    expect(leaseLateFeeColumns(null, true)).toMatchObject({ autoLateFeesEnabled: false, lateFeeSource: null, lateFeePolicyAt: null });
  });
});

describe('lateFeePolicyWords', () => {
  it('reads a policy for the audit log', () => {
    expect(lateFeePolicyWords({ graceDays: 1, basis: LateFeeBasis.FIXED, fixedAmount: D('500'), percentRate: null })).toBe('500.00 after 1 day');
    expect(lateFeePolicyWords({ graceDays: 5, basis: LateFeeBasis.PERCENT, fixedAmount: null, percentRate: D('0.05') })).toBe(
      '5.00% of unpaid rent after 5 days',
    );
    expect(lateFeePolicyWords(null)).toBe('None');
  });
});
