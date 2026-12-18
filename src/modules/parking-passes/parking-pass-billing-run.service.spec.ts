import { PrismaService } from '../../core/database/prisma.service';
import { ParkingPassBillingRunService } from './parking-pass-billing-run.service';
import { CAR_ID, PROPERTY_ID, ParkingPassLedger, day, money } from './parking-pass-ledger.fixture';

const mockLedger = new ParkingPassLedger();
const mockFindMany = jest.fn<Promise<{ id: string }[]>, [{ where: Record<string, unknown> }]>();

jest.mock('../../core/database/tenant-context', () => ({
  withTenantContext: () => ({ parkingPass: { findMany: mockFindMany } }),
  runInTenantTransaction: (_prisma: unknown, _org: unknown, fn: (tx: unknown) => unknown) => fn(mockLedger.client),
}));

describe('ParkingPassBillingRunService', () => {
  const service = new ParkingPassBillingRunService({} as PrismaService);

  /** A pass paid through 10 March 2026, as the database holds it. */
  const addPass = async (plate: string, leaseId: string) => {
    mockLedger.addLease(leaseId, `resident-${plate}`);
    const pass = await mockLedger.client.parkingPass.create({
      data: {
        organizationId: 'org-1',
        propertyId: PROPERTY_ID,
        vehicleTypeId: CAR_ID,
        plateDisplay: plate,
        plateKey: plate,
        holderName: 'Ada Santos',
        leaseId,
        paidUntil: day('2026-03-10'),
        payments: {
          create: {
            amount: money('1500.00'),
            periodStart: day('2026-02-10'),
            periodEnd: day('2026-03-10'),
            anchorDay: 10,
            method: 'CASH',
            takenById: 'user-1',
          },
        },
      },
    });
    return pass.id;
  };

  it('backfills every open, linked, auto-renew pass once, and one failing pass does not stop the rest', async () => {
    const behind = await addPass('AAA1', 'lease-1');
    const other = await addPass('BBB2', 'lease-2');
    mockFindMany.mockResolvedValue([{ id: 'missing' }, { id: behind }, { id: other }]);
    const logged = jest.spyOn(service['logger'], 'error').mockImplementation(() => undefined);

    await expect(service.runForOrganization('org-1', day('2026-05-20'))).resolves.toBe(6);
    await expect(service.runForOrganization('org-1', day('2026-05-20'))).resolves.toBe(0);

    expect(mockLedger.openPassBills(behind).map((bill) => bill.dueDate)).toEqual([
      day('2026-03-10'),
      day('2026-04-10'),
      day('2026-05-10'),
    ]);
    expect(mockLedger.openPassBills(other)).toHaveLength(3);
    expect(logged).toHaveBeenCalledTimes(2);
    expect(mockFindMany.mock.calls[0][0].where).toEqual({
      endedAt: null,
      autoRenew: true,
      paidUntil: { lte: day('2026-05-20') },
      OR: [{ leaseId: { not: null } }, { ownershipId: { not: null } }],
    });
  });
});
