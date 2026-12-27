import { randomUUID } from 'node:crypto';

import { BillStatus, BillType, PaymentMethod, Prisma, PropertyMode, SmsLogStatus } from '@prisma/client';

import { PropertyScope } from '../../src/core/auth/property-scope';
import { PropertyScopeService } from '../../src/core/auth/property-scope.service';
import { PrismaService } from '../../src/core/database/prisma.service';
import { runInTenantTransaction } from '../../src/core/database/tenant-context';
import { TenantPrismaService } from '../../src/core/database/tenant-prisma.service';
import { SmsService } from '../../src/core/sms/sms.service';
import { R2StorageService } from '../../src/core/storage/r2-storage.service';
import { AuditEventsService } from '../../src/modules/audit-events/audit-events.service';
import { BillsService } from '../../src/modules/bills/bills.service';
import { DelinquencyService } from '../../src/modules/reports/delinquency.service';
import { RevenueBasis } from '../../src/modules/reports/dto/revenue-by-resident-query.dto';
import { ReportsService } from '../../src/modules/reports/reports.service';

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const MARCH = { from: '2026-03-01', to: '2026-03-31' };
const SHARED_DUE_DATE = '2024-06-05';
const BILLS_SHARING_A_DUE_DATE = 57;
const PAGE_SIZE = 10;

interface SeedBill {
  amount: number;
  due: string;
  /** Payments as [amount, paid on, voided]. */
  payments?: [number, string, boolean?][];
  reminders?: { stage: string; sentAt: string; status?: SmsLogStatus }[];
  extra?: Partial<Prisma.BillUncheckedCreateInput>;
}

/**
 * Revenue by tenant, delinquency and the bills list against a real Postgres, as the app's
 * own role under row-level security. The reports add bills and payments up in raw SQL, and
 * only a database can show how rows that share a due date are paged.
 */
describe('tenant reports (Postgres)', () => {
  const prisma = new PrismaService();
  let scope: PropertyScope = PropertyScope.ALL;
  let reports: ReportsService;
  let delinquency: DelinquencyService;
  let bills: BillsService;
  let org: Awaited<ReturnType<typeof seedOrganization>>;

  beforeAll(async () => {
    org = await seedOrganization('Tenant reports');
    const { ana, ben } = org.homes;

    // Ana, unit 1A of Tower A.
    await seedBill(org.id, ana, { amount: 1000, due: '2026-03-05', payments: [[400, '2026-03-05'], [600, '2026-03-20']] });
    await seedBill(org.id, ana, {
      amount: 500.5,
      due: '2026-03-10',
      payments: [[100.25, '2026-03-12'], [400, '2026-03-13', true]],
      reminders: [
        { stage: 'DUE', sentAt: '2026-03-10' },
        { stage: 'OVERDUE_1', sentAt: '2026-03-17', status: SmsLogStatus.FAILED },
      ],
    });
    await seedBill(org.id, ana, { amount: 9000, due: '2026-03-06', payments: [[9000, '2026-03-06']], extra: { type: BillType.OTHER, isDeposit: true, chargeName: 'Deposit' } });
    await seedBill(org.id, ana, {
      amount: 777,
      due: '2026-03-07',
      extra: { status: BillStatus.CANCELLED, cancelledAt: day('2026-03-08'), cancellationReason: 'Billed twice' },
    });
    // Ben, who owns unit 1B of Tower B, pays one bill in February and one a day late.
    await seedBill(org.id, ben, { amount: 300, due: '2026-02-28', payments: [[300, '2026-03-01']] });
    await seedBill(org.id, ben, { amount: 200, due: '2026-03-15', payments: [[250, '2026-03-15']] });

    const elsewhere = await seedOrganization('Tenant reports elsewhere');
    await seedBill(elsewhere.id, elsewhere.homes.ana, { amount: 5000, due: '2026-03-05', payments: [[4000, '2026-03-05']] });

    const tenant = new TenantPrismaService({ session: { session: { activeOrganizationId: org.id } } } as never, prisma);
    const propertyScope = { resolve: () => Promise.resolve(scope) } as unknown as PropertyScopeService;
    reports = new ReportsService(tenant, propertyScope);
    delinquency = new DelinquencyService(tenant, { isConfigured: false } as SmsService, propertyScope);
    bills = new BillsService(tenant, {} as R2StorageService, propertyScope, prisma, new AuditEventsService(tenant));
  });

  afterEach(() => {
    scope = PropertyScope.ALL;
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('bills by due date, without deposits, cancelled bills, or voided payments', async () => {
    const report = await reports.getRevenueByResident({ ...MARCH, basis: RevenueBasis.BILLED });

    expect(report.groups.map((group) => [group.residentName, group.subtotal, group.subtotalPaid, group.subtotalBalance])).toEqual([
      ['Ana Reyes', '1500.50', '1100.25', '400.25'],
      ['Ben Cruz', '200.00', '250.00', '0.00'],
    ]);
    expect(report.groups[0].rows.map(({ date, amount, paid, balance, unitLabel }) => [date, amount, paid, balance, unitLabel])).toEqual([
      ['2026-03-05', '1000.00', '1000.00', '0.00', 'Unit 1A · Tower A'],
      ['2026-03-10', '500.50', '100.25', '400.25', 'Unit 1A · Tower A'],
    ]);
    expect(report).toMatchObject({ total: '1700.50', totalPaid: '1350.25', totalBalance: '400.25', rowCount: 3 });
  });

  it('collects by payment date, without deposits or voided payments', async () => {
    const report = await reports.getRevenueByResident({ ...MARCH, basis: RevenueBasis.COLLECTED });

    expect(report.groups.map((group) => [group.residentName, group.subtotal, group.subtotalPaid])).toEqual([
      ['Ana Reyes', '1100.25', null],
      ['Ben Cruz', '550.00', null],
    ]);
    expect(report.groups[1].rows.map(({ date, amount, kind }) => [date, amount, kind])).toEqual([
      ['2026-03-01', '300.00', 'Cash'],
      ['2026-03-15', '250.00', 'Cash'],
    ]);
    expect(report).toMatchObject({ total: '1650.25', rowCount: 5 });
  });

  it.each([RevenueBasis.BILLED, RevenueBasis.COLLECTED])('sums %s up without its rows, and opens one tenant at a time', async (basis) => {
    const full = await reports.getRevenueByResident({ ...MARCH, basis });

    expect(await reports.getRevenueByResident({ ...MARCH, basis, summary: true })).toEqual({
      ...full,
      groups: full.groups.map((group) => ({ ...group, rows: [] })),
    });
    expect(full.groups.map((group) => group.rowCount)).toEqual(full.groups.map((group) => group.rows.length));
    for (const group of full.groups) {
      const opened = await reports.getRevenueByResident({ ...MARCH, basis, residentId: group.residentId });
      expect(opened.groups).toEqual([group]);
      expect(opened.total).toBe(group.subtotal);
    }
  });

  it('opens no tenant outside the caller limits', async () => {
    const residentId = org.homes.ana.residentId;
    scope = PropertyScope.forMember('member', [org.properties[1]]);

    expect((await reports.getRevenueByResident({ ...MARCH, basis: RevenueBasis.BILLED, residentId })).groups).toEqual([]);
    expect((await delinquency.getReport({ asOf: '2026-03-31', months: 3, residentId })).residents).toEqual([]);
  });

  it('sums delinquency up without the reminders, and opens one tenant at a time', async () => {
    const query = { asOf: '2026-03-31', months: 3 };
    const full = await delinquency.getReport(query);

    expect(await delinquency.getReport({ ...query, summary: true })).toEqual({
      ...full,
      residents: full.residents.map((resident) => ({ ...resident, reminders: [] })),
    });
    expect(full.residents[0].reminderCount).toBe(2);
    const opened = await delinquency.getReport({ ...query, residentId: full.residents[0].residentId });
    expect(opened.residents).toEqual(full.residents);
  });

  it.each([RevenueBasis.BILLED, RevenueBasis.COLLECTED])('keeps %s to a property and to the caller limits', async (basis) => {
    const names = async (propertyId?: string) =>
      (await reports.getRevenueByResident({ ...MARCH, basis, propertyId })).groups.map((group) => group.residentName);

    expect(await names(org.properties[0])).toEqual(['Ana Reyes']);
    // An owner's bill reaches its property through the ownership, not a lease.
    expect(await names(org.properties[1])).toEqual(['Ben Cruz']);
    scope = PropertyScope.forMember('member', [org.properties[1]]);
    expect(await names()).toEqual(['Ben Cruz']);
    scope = PropertyScope.NONE;
    expect(await names()).toEqual([]);
  });

  it('judges each bill by its last payment, and chases the oldest one still owed', async () => {
    const report = await delinquency.getReport({ asOf: '2026-03-31', months: 3 });

    // Ben was late once and owes nothing, so he is not listed.
    expect(report.residents).toHaveLength(1);
    expect(report.residents[0]).toMatchObject({
      residentName: 'Ana Reyes',
      units: ['Unit 1A · Tower A'],
      // The deposit was paid on its due date.
      onTimeCount: 1,
      lateCount: 2,
      avgDaysLate: 15,
      maxDaysLate: 15,
      openOverdueCount: 1,
      openOverdueAmount: '400.25',
      oldestDaysOverdue: 21,
      remindersSent: 1,
    });
    expect(report.residents[0].chaseBillId).toEqual(expect.any(String));
    expect(report.residents[0].reminders.map((entry) => entry.stage)).toEqual(['DUE', 'OVERDUE_1']);
    expect(report.totals).toMatchObject({ residentCount: 1, openOverdue: '400.25', remindersSent: 1 });
  });

  it('credits a reminder with the payment that followed it, and never an undelivered one', async () => {
    const { effectiveness } = await delinquency.getReport({ asOf: '2026-03-31', months: 3 });

    expect(effectiveness).toEqual([expect.objectContaining({ stage: 'DUE', sent: 1, converted: 1, rate: 100 })]);
  });

  it('does not call a bill due today late, and leaves later bills out', async () => {
    const today = await delinquency.getReport({ asOf: '2026-03-10', months: 1 });

    expect(today.residents).toEqual([]);
  });

  it('keeps delinquency to a property and to the caller limits', async () => {
    const report = { asOf: '2026-03-31', months: 3 };

    expect((await delinquency.getReport({ ...report, propertyId: org.properties[1] })).residents).toEqual([]);
    scope = PropertyScope.forMember('member', [org.properties[1]]);
    const limited = await delinquency.getReport(report);
    expect(limited.residents).toEqual([]);
    expect(limited.effectiveness).toEqual([]);
  });

  it('pages bills that share a due date without repeating or skipping one', async () => {
    const paged = await seedOrganization('Tenant reports paging');
    const { ana } = paged.homes;
    const ids = Array.from({ length: BILLS_SHARING_A_DUE_DATE }, () => randomUUID());
    await runInTenantTransaction(prisma, paged.id, (tx) =>
      tx.bill.createMany({
        data: ids.map((id) => ({
          id,
          organizationId: paged.id,
          residentId: ana.residentId,
          leaseId: ana.leaseId,
          type: BillType.OTHER,
          amount: 100,
          dueDate: day(SHARED_DUE_DATE),
        })),
      }),
    );
    const tenant = new TenantPrismaService({ session: { session: { activeOrganizationId: paged.id } } } as never, prisma);
    const service = new BillsService(
      tenant,
      {} as R2StorageService,
      { resolve: () => Promise.resolve(PropertyScope.ALL) } as unknown as PropertyScopeService,
      prisma,
      new AuditEventsService(tenant),
    );

    const seen: string[] = [];
    for (let page = 1; page <= Math.ceil(ids.length / PAGE_SIZE); page += 1) {
      seen.push(...(await service.getAllBills({ page, limit: PAGE_SIZE })).data.map((bill) => bill.id));
      // Rewriting a row moves it in the table, which used to be enough to reorder the rest.
      await runInTenantTransaction(prisma, paged.id, (tx) =>
        tx.bill.update({ where: { id: ids[page] }, data: { notes: `Touched on page ${page}` } }),
      );
    }

    expect(seen).toEqual([...ids].sort().reverse());
  });

  it('lists newer due dates first', async () => {
    const { data } = await bills.getAllBills({ page: 1, limit: PAGE_SIZE });

    const dueDates = data.map((bill) => new Date(bill.dueDate).getTime());
    expect(dueDates).toEqual([...dueDates].sort((a, b) => b - a));
  });

  interface Home {
    residentId: string;
    leaseId?: string;
    ownershipId?: string;
  }

  /** Two properties with one unit each. Ana rents the first, and Ben owns the second. */
  async function seedOrganization(name: string) {
    const { id } = await prisma.organization.create({ data: { name, slug: `tenant-reports-${randomUUID()}` } });
    return runInTenantTransaction(prisma, id, async (tx) => {
      const type = await tx.propertyType.create({ data: { organizationId: id, name: 'Building' } });
      const properties: string[] = [];
      const units: string[] = [];
      for (const letter of ['A', 'B']) {
        const property = await tx.property.create({
          data: { organizationId: id, propertyTypeId: type.id, name: `Tower ${letter}`, addressLine: '1 Test Street', city: 'Manila', mode: PropertyMode.RENTAL },
        });
        const floor = await tx.floor.create({ data: { organizationId: id, propertyId: property.id, level: 1 } });
        const unit = await tx.unit.create({
          data: { organizationId: id, propertyId: property.id, floorId: floor.id, unitNo: `1${letter}` },
        });
        properties.push(property.id);
        units.push(unit.id);
      }
      const resident = async (firstName: string, lastName: string) =>
        (await tx.resident.create({ data: { organizationId: id, firstName, lastName, contactNo: '09170000000' } })).id;
      const anaId = await resident('Ana', 'Reyes');
      const benId = await resident('Ben', 'Cruz');
      const lease = await tx.lease.create({
        data: { organizationId: id, unitId: units[0], residentId: anaId, startDate: day('2024-01-01'), endDate: day('2099-12-31'), monthlyRent: 1000, dueDay: 5 },
      });
      const ownership = await tx.unitOwnership.create({
        data: { organizationId: id, unitId: units[1], residentId: benId, startDate: day('2024-01-01') },
      });
      const homes: { ana: Home; ben: Home } = {
        ana: { residentId: anaId, leaseId: lease.id },
        ben: { residentId: benId, ownershipId: ownership.id },
      };
      return { id, properties, homes };
    });
  }

  function seedBill(organizationId: string, home: Home, seed: SeedBill): Promise<void> {
    return runInTenantTransaction(prisma, organizationId, async (tx) => {
      const bill = await tx.bill.create({
        data: { organizationId, ...home, type: BillType.OTHER, amount: seed.amount, dueDate: day(seed.due), ...seed.extra },
      });
      for (const [amount, paidOn, voided] of seed.payments ?? []) {
        await tx.payment.create({
          data: {
            organizationId,
            billId: bill.id,
            amount,
            paidOn: day(paidOn),
            method: PaymentMethod.CASH,
            acknowledgementNo: `AR-${randomUUID()}`,
            ...(voided && { voidedAt: day(paidOn), voidReason: 'Entered twice' }),
          },
        });
      }
      for (const { stage, sentAt, status = SmsLogStatus.SENT } of seed.reminders ?? []) {
        await tx.smsLog.create({
          data: { organizationId, billId: bill.id, reminderStage: stage, status, createdAt: day(sentAt), recipient: '09170000000', body: 'Reminder' },
        });
      }
    });
  }
});
