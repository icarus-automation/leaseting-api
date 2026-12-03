import { AuditAction, LateFeeBasis, LateFeePolicySource, Prisma } from '@prisma/client';

import { updateLeaseLateFees } from './lease-late-fees';

const D = (value: string) => new Prisma.Decimal(value);

const off = {
  autoLateFeesEnabled: false,
  lateFeeSource: null,
  lateFeeGraceDays: null,
  lateFeeBasis: null,
  lateFeeFixedAmount: null,
  lateFeePercentRate: null,
  lateFeePolicyAt: null,
};

describe('updateLeaseLateFees', () => {
  const audit = { record: jest.fn() };
  const makeTx = (lease: Record<string, unknown>) => ({
    lease: {
      findFirst: jest.fn().mockResolvedValue({
        id: 'lease-1',
        terminatedAt: null,
        resident: { firstName: 'Ana', lastName: 'Cruz' },
        unit: { unitNo: '101', propertyId: 'property-1' },
        ...off,
        ...lease,
      }),
      update: jest.fn(({ data }: { data: Record<string, unknown> }) => Promise.resolve({ ...off, ...lease, ...data })),
    },
    property: { findFirst: jest.fn().mockResolvedValue(null) },
    lateFeeRule: {
      findFirst: jest.fn().mockResolvedValue({
        isEnabled: true,
        graceDays: 5,
        basis: LateFeeBasis.FIXED,
        fixedAmount: D('500'),
        percentRate: null,
      }),
    },
  });
  const run = (tx: ReturnType<typeof makeTx>, body: Record<string, unknown>) =>
    updateLeaseLateFees(tx as never, audit as never, {
      organizationId: 'org-1',
      leaseId: 'lease-1',
      body: body as never,
      actor: { id: 'user-1', name: 'Staff', email: 's@example.com' },
    });

  beforeEach(() => jest.clearAllMocks());

  it('turns late fees on with the default locked on the lease, and audits the legal confirmation', async () => {
    const tx = makeTx({});
    const result = await run(tx, { enabled: true, policy: 'DEFAULT', confirmLegal: true });

    expect(tx.lease.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          autoLateFeesEnabled: true,
          lateFeeSource: LateFeePolicySource.ORG_DEFAULT,
          lateFeeGraceDays: 5,
          lateFeeFixedAmount: D('500'),
        }) as unknown,
      }),
    );
    expect(result).toMatchObject({ enabled: true, policy: { source: 'ORG_DEFAULT', graceDays: 5, fee: { kind: 'FIXED', amount: '500.00' } } });
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: AuditAction.LEASE_LATE_FEES_CHANGED,
        target: expect.objectContaining({ id: 'lease-1', label: 'Ana Cruz · 101' }) as unknown,
        before: { automaticLateFees: 'Off', policy: 'None', fee: 'None' },
        after: { automaticLateFees: 'On', policy: 'Organization default', fee: '500.00 after 5 days', legalConfirmed: 'Yes' },
      }),
    );
  });

  it('turns late fees off and keeps the locked policy', async () => {
    const tx = makeTx({
      autoLateFeesEnabled: true,
      lateFeeSource: LateFeePolicySource.CUSTOM,
      lateFeeGraceDays: 3,
      lateFeeBasis: LateFeeBasis.FIXED,
      lateFeeFixedAmount: D('750'),
    });
    const result = await run(tx, { enabled: false });

    expect(tx.lease.update).toHaveBeenCalledWith(expect.objectContaining({ data: { autoLateFeesEnabled: false } }));
    expect(result).toMatchObject({ enabled: false, policy: { source: 'CUSTOM', fee: { amount: '750.00' } } });
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ after: { automaticLateFees: 'Off', policy: 'Custom', fee: '750.00 after 3 days' } }),
    );
  });

  it('refuses to turn late fees on for a terminated lease', async () => {
    const tx = makeTx({ terminatedAt: new Date('2026-11-01') });
    await expect(run(tx, { enabled: true, policy: 'DEFAULT', confirmLegal: true })).rejects.toThrow(/terminated/);
    expect(tx.lease.update).not.toHaveBeenCalled();
  });
});
