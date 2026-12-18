import { randomUUID } from 'node:crypto';

import { AuditAction, BillStatus, BillType, PropertyMode } from '@prisma/client';

import { PropertyScope } from '../../src/core/auth/property-scope';
import { PropertyScopeService } from '../../src/core/auth/property-scope.service';
import { PrismaService } from '../../src/core/database/prisma.service';
import { runInTenantTransaction } from '../../src/core/database/tenant-context';
import { TenantPrismaService } from '../../src/core/database/tenant-prisma.service';
import { R2StorageService } from '../../src/core/storage/r2-storage.service';
import { AuditEventsService } from '../../src/modules/audit-events/audit-events.service';
import { BillsService } from '../../src/modules/bills/bills.service';
import { RentBillingService } from '../../src/modules/bills/rent-billing.service';
import { ParkingPassBillingRunService } from '../../src/modules/parking-passes/parking-pass-billing-run.service';
import { ParkingPassesService, PassActor } from '../../src/modules/parking-passes/parking-passes.service';
import { PaymentDestinationsService } from '../../src/modules/payment-destinations/payment-destinations.service';

const DAY_MS = 24 * 60 * 60 * 1000;
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const isoDay = (date: Date) => date.toISOString().slice(0, 10);
const SOLD_ON = day('2026-02-10');
const THREE_MONTHS_DUE = day('2026-05-20');

/**
 * Cancelling bills and parking pass billing against a real Postgres. The partial unique
 * indexes that let a cancelled bill free its month, and the check that a cancelled bill
 * has a reason and a time, live only in the database, so mocked specs cannot see them.
 */
describe('bill cancellation (Postgres)', () => {
  const prisma = new PrismaService();
  let organizationId: string;
  let bills: BillsService;
  let passes: ParkingPassesService;
  let actor: PassActor;
  const ids = { property: '', car: '', lease: '' };
  const passRun = new ParkingPassBillingRunService(prisma);

  const sell = () =>
    passes.sellParkingPass(
      actor,
      { propertyId: ids.property, vehicleTypeId: ids.car, plate: randomUUID().slice(0, 8), leaseId: ids.lease },
      SOLD_ON,
    );
  const passBills = (passId: string) =>
    runInTenantTransaction(prisma, organizationId, (tx) =>
      tx.bill.findMany({ where: { parkingPassId: passId }, orderBy: [{ billingPeriod: 'asc' }, { createdAt: 'asc' }] }),
    );
  const summary = async (passId: string) =>
    (await passBills(passId)).map((bill) => `${bill.billingPeriod && isoDay(bill.billingPeriod)} ${bill.status}`);

  beforeAll(async () => {
    const organization = await prisma.organization.create({
      data: { name: 'Bill cancellation', slug: `bill-cancellation-${randomUUID()}` },
    });
    organizationId = organization.id;
    const user = await prisma.user.create({ data: { name: 'Ada Admin', email: `cancel-${randomUUID()}@example.test` } });
    actor = { id: user.id, name: user.name, email: user.email, audience: 'staff', permissions: ['parking_passes:sell'] };

    const tenant = new TenantPrismaService(
      { session: { session: { activeOrganizationId: organizationId } } } as never,
      prisma,
    );
    const audit = new AuditEventsService(tenant);
    const scope = {
      resolve: () => Promise.resolve(PropertyScope.ALL),
      assertProperty: () => Promise.resolve(),
    } as unknown as PropertyScopeService;
    bills = new BillsService(tenant, {} as R2StorageService, scope, prisma, audit);
    // Cash only, which never reads a destination.
    const destinations = new PaymentDestinationsService(prisma, tenant, {} as R2StorageService, scope, audit);
    passes = new ParkingPassesService(prisma, tenant, scope, destinations, audit);

    await runInTenantTransaction(prisma, organizationId, async (tx) => {
      ids.car = (await tx.vehicleType.create({ data: { organizationId, name: 'Car' } })).id;
      const propertyType = await tx.propertyType.create({ data: { organizationId, name: 'Building' } });
      const property = await tx.property.create({
        data: {
          organizationId,
          name: 'Mabini Residences',
          addressLine: '1 Mabini St.',
          city: 'Manila',
          mode: PropertyMode.RENTAL,
          propertyTypeId: propertyType.id,
        },
      });
      ids.property = property.id;
      const floor = await tx.floor.create({ data: { organizationId, propertyId: property.id, level: 1 } });
      const unit = await tx.unit.create({
        data: { organizationId, propertyId: property.id, floorId: floor.id, unitNo: '4B' },
      });
      const resident = await tx.resident.create({
        data: { organizationId, firstName: 'Maria', lastName: 'Santos', contactNo: '09170000000' },
      });
      ids.lease = (
        await tx.lease.create({
          data: {
            organizationId,
            unitId: unit.id,
            residentId: resident.id,
            startDate: day('2026-01-01'),
            endDate: day('2099-12-31'),
            monthlyRent: 18000,
            dueDay: 5,
          },
        })
      ).id;
      await tx.parkingPassPrice.create({
        data: { organizationId, propertyId: ids.property, vehicleTypeId: ids.car, amount: 1500 },
      });
    });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('backfills a pass that is months behind, and adds nothing on a repeat', async () => {
    const sold = await sell();

    await passRun.runForOrganization(organizationId, THREE_MONTHS_DUE);
    await passRun.runForOrganization(organizationId, THREE_MONTHS_DUE);

    expect(await summary(sold.id)).toEqual(['2026-03-11 UNPAID', '2026-04-11 UNPAID', '2026-05-11 UNPAID']);
  });

  it('cancels with a reason, audits it, and frees the month for one replacement', async () => {
    const sold = await sell();
    await passes.setParkingPassAutoRenew(sold.id, { autoRenew: false }, SOLD_ON);
    const billed = await passes.createParkingPassBill(sold.id, SOLD_ON);
    const billId = billed.openBills[0].id;

    const cancelled = await bills.cancelBill(billId, { reason: 'Billed the wrong tenant' }, actor);
    await passes.createParkingPassBill(sold.id, SOLD_ON);
    await passes.createParkingPassBill(sold.id, SOLD_ON);

    expect(cancelled).toMatchObject({
      status: BillStatus.CANCELLED,
      cancellationReason: 'Billed the wrong tenant',
      cancelledByName: 'Ada Admin',
    });
    expect(cancelled.cancelledAt).toBeInstanceOf(Date);
    // Auto-renew off cancelled the first, staff the second; the third is the replacement.
    expect(await summary(sold.id)).toEqual(['2026-03-11 CANCELLED', '2026-03-11 CANCELLED', '2026-03-11 UNPAID']);

    const event = await runInTenantTransaction(prisma, organizationId, (tx) =>
      tx.auditEvent.findFirstOrThrow({ where: { targetId: billId, action: AuditAction.BILL_CANCELLED } }),
    );
    expect(event).toMatchObject({ actorName: 'Ada Admin', propertyId: ids.property });
    expect(event.after).toMatchObject({
      tenant: 'Maria Santos',
      unit: '4B',
      dueDate: '2026-03-10',
      reason: 'Billed the wrong tenant',
    });
  });

  it('cancels only the month a counter renewal paid', async () => {
    const sold = await sell();
    await passRun.runForOrganization(organizationId, THREE_MONTHS_DUE);

    await passes.renewParkingPass(actor, sold.id, {}, THREE_MONTHS_DUE);

    expect(await summary(sold.id)).toEqual([
      '2026-03-11 UNPAID',
      '2026-04-11 UNPAID',
      '2026-05-11 CANCELLED',
      '2026-06-21 UNPAID',
    ]);
    const [cancelled] = (await passBills(sold.id)).filter((bill) => bill.status === BillStatus.CANCELLED);
    expect(cancelled).toMatchObject({
      cancellationReason: 'This month was paid at the counter.',
      cancelledByName: null,
      cancelledByUserId: null,
    });
  });

  it('leaves started months owed when the pass ends, and cancels the month ahead', async () => {
    const behind = await sell();
    await passRun.runForOrganization(organizationId, THREE_MONTHS_DUE);
    await passes.endParkingPass(actor, behind.id, { reason: 'Moved out' }, THREE_MONTHS_DUE);
    await passRun.runForOrganization(organizationId, day('2026-08-20'));
    expect(await summary(behind.id)).toEqual(['2026-03-11 UNPAID', '2026-04-11 UNPAID', '2026-05-11 UNPAID']);

    const paidUp = await sell();
    await passes.endParkingPass(actor, paidUp.id, { reason: 'Sold the car' }, SOLD_ON);
    expect(await summary(paidUp.id)).toEqual(['2026-03-11 CANCELLED']);
  });

  it('raises a replacement for a cancelled rent bill on the next run, and only one', async () => {
    const rent = new RentBillingService(prisma);
    const rentBills = () =>
      runInTenantTransaction(prisma, organizationId, (tx) =>
        tx.bill.findMany({ where: { leaseId: ids.lease, type: BillType.RENT }, orderBy: { createdAt: 'asc' } }),
      );
    // The run bills rent due within a week, so put this month's due day inside that window.
    const soon = new Date(Date.now() + 2 * DAY_MS);
    await runInTenantTransaction(prisma, organizationId, (tx) =>
      tx.lease.update({ where: { id: ids.lease }, data: { dueDay: soon.getUTCDate() } }),
    );
    await rent.runForOrganization(organizationId);
    const [first] = await rentBills();

    await bills.cancelBill(first.id, { reason: 'Wrong amount' }, actor);
    await rent.runForOrganization(organizationId);
    await rent.runForOrganization(organizationId);

    const samePeriod = (await rentBills()).filter((bill) => bill.billingPeriod?.getTime() === first.billingPeriod?.getTime());
    expect(samePeriod.map((bill) => bill.status)).toEqual([BillStatus.CANCELLED, BillStatus.UNPAID]);
  });

  it('refuses a cancelled bill without a reason and a time, whoever writes it', async () => {
    const sold = await sell();
    const [bill] = await passBills(sold.id);

    await expect(
      runInTenantTransaction(prisma, organizationId, (tx) =>
        tx.bill.update({ where: { id: bill.id }, data: { status: BillStatus.CANCELLED } }),
      ),
    ).rejects.toThrow('bills_cancellation_details');
  });
});
