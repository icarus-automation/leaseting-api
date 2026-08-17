import { BillType, PaymentMethod, Prisma } from '@prisma/client';
import { addDays, addMonths, addYears, subDays, subMonths } from 'date-fns';

import { prisma } from '../src/core/database/prisma.client';
import {
  SeedContext,
  billMonths,
  billUtility,
  dateOnly,
  electricity,
  ensurePropertyType,
  periodOf,
  seedReminderLadder,
  uploadFloorPlan,
  useOrganizationContext,
  water,
} from './seed-support';

/**
 * Production opening data for the organization created by prisma/seed.ts.
 *
 * One boarding house — the real Brickstone floor plan, its eight units mapped
 * with the outlines traced in the app — carrying two months of trading: rent
 * settled, one tenant overdue and chased by SMS, one part payment, one lease
 * running out, and three vacancies. Five tenancies is enough to make every
 * screen (dashboard, receivables, delinquency, SOA, Kit) show real numbers on
 * day one instead of an empty state.
 *
 * Idempotent: it skips if the property already exists, so re-running after a
 * redeploy adds nothing.
 *
 * Run after prisma/seed.ts, or use prisma/seed-prod.ts which does both.
 */
const ORG_SLUG = 'icarus-automation';
const BOARDING_HOUSE = 'Brickstone Boarding House';
const MONTHLY_RENT = 4500;
const DEPOSIT_MONTHS = 2;

/**
 * Unit outlines as mapped against prisma/assets/sample-floor.png in the app —
 * four rooms per row either side of the central stair hall, each polygon
 * covering the bedroom and its ensuite. Normalized 0-1, and deliberately not
 * perfect rectangles: these are the traced coordinates, not idealised boxes.
 */
const UNIT_OUTLINES: Record<string, Prisma.InputJsonValue> = {
  '101': {
    points: [
      [0.02234451949081744, 0.07958983888601029],
      [0.2021520467836257, 0.07862272089761571],
      [0.2021520467836257, 0.3847798036465638],
      [0.022426645710321, 0.3857469216349584],
    ],
  },
  '102': {
    points: [
      [0.2125320787845319, 0.07755929803239642],
      [0.3961287399289183, 0.078526416020791],
      [0.3954037636464041, 0.3862786330675679],
      [0.2141462837885675, 0.3852152102023487],
    ],
  },
  '103': {
    points: [
      [0.6018945669257891, 0.07896182257657594],
      [0.7855733542896789, 0.07896182257657594],
      [0.7852108661484218, 0.3857469216349584],
      [0.6017303144867818, 0.3867140396233529],
    ],
  },
  '104': {
    points: [
      [0.7960355125100887, 0.07953965183752418],
      [0.9773502824858759, 0.07953965183752416],
      [0.9781573849878936, 0.3853617021276596],
      [0.7976497175141243, 0.384394584139265],
    ],
  },
  '105': {
    points: [
      [0.02061420500403551, 0.5254081237911026],
      [0.2015431799838579, 0.5254081237911026],
      [0.2015431799838579, 0.8291644100580272],
      [0.02061420500403551, 0.8310986460348163],
    ],
  },
  '106': {
    points: [
      [0.2150355125100888, 0.5263752417794971],
      [0.396771589991929, 0.5263752417794971],
      [0.3975786924939467, 0.8330328820116055],
      [0.214228410008071, 0.8330328820116055],
    ],
  },
  '107': {
    points: [
      [0.6024213075060534, 0.526375241779497],
      [0.7849644874899111, 0.5283094777562862],
      [0.7857715899919289, 0.832065764023211],
      [0.6024213075060533, 0.8291644100580272],
    ],
  },
  '108': {
    points: [
      [0.7968426150121065, 0.5263752417794971],
      [0.9781573849878936, 0.5254081237911026],
      [0.9813857949959646, 0.8340000000000001],
      [0.798456820016142, 0.8340000000000001],
    ],
  },
};

export async function seedProdData(): Promise<void> {
  const organization = await prisma.organization.findUnique({ where: { slug: ORG_SLUG } });
  if (!organization) {
    throw new Error(`Organization "${ORG_SLUG}" not found. Run prisma/seed.ts first.`);
  }

  const existing = await prisma.property.findFirst({
    where: { organizationId: organization.id, name: BOARDING_HOUSE },
    select: { id: true },
  });
  if (existing) {
    console.log(`"${BOARDING_HOUSE}" is already seeded for "${ORG_SLUG}". Skipping.`);
    return;
  }

  // Outside the transaction: a slow upload should not hold a write lock, and a
  // failed one is survivable — the floor simply has no plan image.
  const planImageKey = await uploadFloorPlan();

  const today = dateOnly(new Date());
  const opened = dateOnly(subMonths(today, 2));
  const firstPeriod = periodOf(opened);
  const secondPeriod = periodOf(addMonths(opened, 1));
  const thisPeriod = periodOf(today);
  /** Every month the house has traded. Leases self-skip the ones they predate. */
  const periods = [firstPeriod, secondPeriod, thisPeriod];

  await prisma.$transaction(async (tx) => {
    const ctx: SeedContext = { tx, organizationId: organization.id };
    // Every table below is FORCE-RLS. In production the app role is not a
    // superuser, so without this the first insert fails its WITH CHECK policy.
    await useOrganizationContext(ctx);

    const boardingHouseTypeId = await ensurePropertyType(
      tx,
      organization.id,
      'Boarding House',
      opened,
    );

    const property = await tx.property.create({
      data: {
        organizationId: organization.id,
        name: BOARDING_HOUSE,
        propertyTypeId: boardingHouseTypeId,
        addressLine: '624 Quezon Ave.',
        city: 'Quezon City',
        createdAt: opened,
      },
    });

    const floor = await tx.floor.create({
      data: {
        organizationId: organization.id,
        propertyId: property.id,
        level: 1,
        name: 'Ground Floor',
        planImageKey,
        createdAt: opened,
      },
    });

    const units: Record<string, { id: string }> = {};
    for (const [unitNo, mapCoordinates] of Object.entries(UNIT_OUTLINES)) {
      units[unitNo] = await tx.unit.create({
        data: {
          organizationId: organization.id,
          propertyId: property.id,
          floorId: floor.id,
          unitNo,
          monthlyRent: MONTHLY_RENT,
          mapCoordinates,
          createdAt: opened,
        },
      });
    }

    const createTenant = (data: {
      firstName: string;
      lastName: string;
      email?: string;
      contactNo: string;
      notes?: string;
      createdAt: Date;
    }) => tx.tenant.create({ data: { organizationId: organization.id, ...data } });

    const createLease = (data: {
      unitId: string;
      tenantId: string;
      startDate: Date;
      endDate: Date;
      dueDay: number;
      notes?: string;
    }) =>
      tx.lease.create({
        data: {
          organizationId: organization.id,
          monthlyRent: MONTHLY_RENT,
          createdAt: data.startDate,
          ...data,
        },
      });

    // ── 101 · Juan Dela Cruz — settled ─────────────────────────────────────
    // Two clean months plus both utilities. The "nothing to chase" baseline
    // every other unit is read against.
    const juan = await createTenant({
      firstName: 'Juan',
      lastName: 'Dela Cruz',
      email: 'juan.delacruz@gmail.com',
      contactNo: '09171234567',
      notes: `Paid ${DEPOSIT_MONTHS} months deposit on move-in. Pays in cash, always early.`,
      createdAt: opened,
    });
    const juanLease = await createLease({
      unitId: units['101'].id,
      tenantId: juan.id,
      startDate: opened,
      endDate: dateOnly(addYears(opened, 1)),
      dueDay: 5,
    });
    await billMonths(ctx, juanLease, MONTHLY_RENT, periods, today, ['auto', 'auto', 'auto']);
    await billUtility(
      ctx,
      juanLease,
      BillType.ELECTRICITY,
      secondPeriod,
      electricity(opened, addMonths(opened, 1), 1420, 1512),
      dateOnly(addDays(secondPeriod, 4)),
    );
    await billUtility(
      ctx,
      juanLease,
      BillType.WATER,
      secondPeriod,
      water(opened, addMonths(opened, 1), 210, 219),
      dateOnly(addDays(secondPeriod, 4)),
    );

    // ── 102 · Maria Santos — overdue, and chased ───────────────────────────
    // First month paid, second never came. The one genuinely overdue tenant:
    // red on the dashboard, top of delinquency, and the SMS ladder below is
    // the trail the reminder job would have left behind.
    const maria = await createTenant({
      firstName: 'Maria',
      lastName: 'Santos',
      email: 'maria.santos@gmail.com',
      contactNo: '09182345678',
      notes: 'Said she would settle after payday. Follow up.',
      createdAt: opened,
    });
    const mariaLease = await createLease({
      unitId: units['102'].id,
      tenantId: maria.id,
      startDate: opened,
      endDate: dateOnly(addYears(opened, 1)),
      dueDay: 5,
    });
    await billMonths(ctx, mariaLease, MONTHLY_RENT, periods, today, ['auto', 'unpaid', 'auto'], {
      method: PaymentMethod.GCASH,
      referenceNo: 'GC-8842013',
    });
    await billUtility(
      ctx,
      mariaLease,
      BillType.WATER,
      secondPeriod,
      water(opened, addMonths(opened, 1), 198, 213),
    );

    const overdueRent = await tx.bill.findFirst({
      where: {
        leaseId: mariaLease.id,
        type: BillType.RENT,
        billingPeriod: secondPeriod,
      },
      select: { id: true, dueDate: true },
    });
    if (overdueRent) {
      await seedReminderLadder(
        ctx,
        organization.name,
        {
          id: overdueRent.id,
          type: BillType.RENT,
          amount: MONTHLY_RENT,
          dueDate: overdueRent.dueDate,
        },
        { firstName: maria.firstName, contactNo: maria.contactNo },
        '102',
        0,
        today,
        // One undeliverable text, so the log is not uniformly clean.
        'OVERDUE_2',
      );
    }

    // ── 103 · Jose Ramirez — paid up, next month already raised ────────────
    // Rent is generated ahead of its due date, so an unpaid future bill is a
    // normal state — and it is the only thing that puts a figure in the
    // "not yet due" column whatever day of the month this is seeded on.
    const joseStart = dateOnly(subDays(today, 42));
    const jose = await createTenant({
      firstName: 'Jose',
      lastName: 'Ramirez',
      email: 'jose.ramirez@gmail.com',
      contactNo: '09193456789',
      createdAt: joseStart,
    });
    const joseLease = await createLease({
      unitId: units['103'].id,
      tenantId: jose.id,
      startDate: joseStart,
      endDate: dateOnly(addYears(joseStart, 1)),
      dueDay: 10,
    });
    await billMonths(
      ctx,
      joseLease,
      MONTHLY_RENT,
      [...periods, periodOf(addMonths(today, 1))],
      today,
      ['auto', 'auto', 'auto', 'unpaid'],
      { method: PaymentMethod.BANK_TRANSFER, referenceNo: 'BPI-449021' },
    );

    // ── 104 · Ana Reyes — lease running out ────────────────────────────────
    // A three-month contract signed at opening, so it expires inside two
    // weeks: the renewal decision, and Kit's LEASE_EXPIRING trigger.
    const ana = await createTenant({
      firstName: 'Ana',
      lastName: 'Reyes',
      email: 'ana.reyes@gmail.com',
      contactNo: '09204567890',
      notes: 'Short-term contract — asked to be reminded before it ends.',
      createdAt: opened,
    });
    const anaLease = await createLease({
      unitId: units['104'].id,
      tenantId: ana.id,
      startDate: opened,
      endDate: dateOnly(addDays(today, 12)),
      dueDay: 5,
      notes: 'Three-month contract. Renewal not yet discussed.',
    });
    await billMonths(ctx, anaLease, MONTHLY_RENT, periods, today, ['auto', 'auto', 'auto'], {
      method: PaymentMethod.GCASH,
      referenceNo: 'GC-9120744',
    });

    // ── 105 · Mark Anthony Bello — part payment ────────────────────────────
    // ₱2,000 against this month's ₱4,500. The bill stays open with a balance,
    // which is the state a statement of account is usually generated for.
    const markStart = dateOnly(subDays(today, 35));
    const mark = await createTenant({
      firstName: 'Mark Anthony',
      lastName: 'Bello',
      email: 'ma.bello@gmail.com',
      contactNo: '09947639238',
      notes: 'Pays in two parts around his payroll dates.',
      createdAt: markStart,
    });
    const markLease = await createLease({
      unitId: units['105'].id,
      tenantId: mark.id,
      startDate: markStart,
      endDate: dateOnly(addYears(markStart, 1)),
      dueDay: 15,
    });
    await billMonths(
      ctx,
      markLease,
      MONTHLY_RENT,
      periods,
      today,
      ['auto', 'auto', { partial: 2000 }],
      { method: PaymentMethod.GCASH, referenceNo: 'GC-9330188' },
    );
    await billUtility(
      ctx,
      markLease,
      BillType.ELECTRICITY,
      thisPeriod,
      electricity(subDays(today, 33), subDays(today, 3), 880, 968),
    );

    // ── 106, 107, 108 · vacant ─────────────────────────────────────────────
    // Three rooms still to let, mapped on the plan and ready to lease from the
    // app. 107 is the oldest vacancy — empty since the doors opened.
  });

  console.log(`Opening data seeded for "${ORG_SLUG}".`);
  console.log(`  ${BOARDING_HOUSE} · 8 units on a mapped ground floor, 5 tenancies`);
  console.log('  101 settled · 102 overdue (chased by SMS) · 103 next month not yet due');
  console.log('  104 lease ending · 105 part-paid · 106/107/108 vacant');
  console.log(
    planImageKey
      ? '  Floor plan uploaded to R2 — unit outlines are already mapped.'
      : '  No floor plan image (R2 unavailable) — outlines are mapped but will not render.',
  );
}
