import { BillType, PaymentMethod, Prisma } from '@prisma/client';
import { addDays, addMonths, addYears, subDays, subMonths } from 'date-fns';

import { rentDueDate } from '../../src/modules/bills/billing-period.util';
import { prisma } from '../../src/core/database/prisma.client';
import {
  DEMO_RENT_PATTERNS,
  RentState,
  SeedContext,
  billMonths,
  billUtility,
  dateOnly,
  electricity,
  ensureChargeItems,
  ensurePropertyType,
  planX,
  singleRentCharge,
  periodOf,
  seedReminderLadder,
  useOrganizationContext,
  water,
} from './support';

/**
 * Production opening data for the organization created by prisma/seeds/index.ts.
 *
 * One boarding house — Brickstone, its eight units already carrying the
 * outlines traced in the app — with two months of trading: rent settled, one
 * tenant overdue and chased by SMS, one part payment, one lease running out,
 * and three vacancies. Five tenancies is enough to make every screen
 * (dashboard, receivables, delinquency, SOA, Kit) show real numbers on day one
 * instead of an empty state.
 *
 * Seeds no files. R2 starts empty on a fresh install, so the floor plan is
 * uploaded through the app at go-live; `planX` in support.ts documents how the
 * seeded outlines expect that plan to be framed.
 *
 * Idempotent: it skips if the property already exists, so re-running after a
 * redeploy adds nothing.
 *
 * Run after prisma/seeds/index.ts, or use prisma/seeds/prod.ts which does both.
 */
/**
 * A run of settled months, each paid `lateBy` days after its due date.
 *
 * The patterns themselves live in support.ts beside the spec that asserts they
 * still land in three different bands — see DEMO_RENT_PATTERNS.
 */
function settledLate(pattern: readonly number[]): RentState[] {
  return pattern.map((lateBy) => ({ lateBy }));
}

export const ORG_SLUG = 'icarus-automation';
export const BOARDING_HOUSE = 'Brickstone Boarding House';
const MONTHLY_RENT = 4500;
const DEPOSIT_MONTHS = 2;

/**
 * Unit outlines exactly as traced in the app against prisma/assets/sample-floor.png
 * — four rooms per row either side of the central stair hall, each polygon
 * covering the bedroom and its ensuite. Normalized 0-1 against that image, and
 * deliberately not perfect rectangles: these are the traced coordinates, not
 * idealised boxes.
 *
 * Kept in their original space rather than rewritten by hand, so the reframing
 * below stays visible and reversible.
 */
const TRACED_OUTLINES: Record<string, { points: number[][] }> = {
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

/** The same outlines, re-framed for a 16:9 plan — see `planX` in support.ts. */
const UNIT_OUTLINES: Record<string, Prisma.InputJsonValue> = Object.fromEntries(
  Object.entries(TRACED_OUTLINES).map(([unitNo, outline]) => [
    unitNo,
    { points: outline.points.map(([x, y]) => [planX(x), y]) },
  ]),
);

export async function seedProdData(): Promise<void> {
  const organization = await prisma.organization.findUnique({ where: { slug: ORG_SLUG } });
  if (!organization) {
    throw new Error(`Organization "${ORG_SLUG}" not found. Run prisma/seeds/index.ts first.`);
  }

  const existing = await prisma.property.findFirst({
    where: { organizationId: organization.id, name: BOARDING_HOUSE },
    select: { id: true },
  });
  if (existing) {
    console.log(`"${BOARDING_HOUSE}" is already seeded for "${ORG_SLUG}". Skipping.`);
    return;
  }

  const today = dateOnly(new Date());
  /**
   * How long the house has been trading.
   *
   * Seven months rather than two, because the delinquency read needs a
   * *pattern* to have something to say. A tenant whose rent has slipped from
   * the 5th to the 12th to the 22nd is the case that feature exists for, and
   * three months of ledger cannot show it — the trend needs at least three
   * settled charges before it will report at all, and a demo that only ever
   * reaches "not enough history" demonstrates nothing.
   */
  const MONTHS_TRADING = 7;
  const opened = dateOnly(subMonths(today, MONTHS_TRADING));
  const secondPeriod = periodOf(addMonths(opened, 1));
  const thisPeriod = periodOf(today);
  /** Every month the house has traded. Leases self-skip the ones they predate. */
  const periods = Array.from({ length: MONTHS_TRADING + 1 }, (_, month) =>
    periodOf(addMonths(opened, month)),
  );

  await prisma.$transaction(async (tx) => {
    const ctx: SeedContext = { tx, organizationId: organization.id };
    // Every table below is FORCE-RLS. In production the app role is not a
    // superuser, so without this the first insert fails its WITH CHECK policy.
    await useOrganizationContext(ctx);

    await ensureChargeItems(tx, organization.id, opened);
    const boardingHouseTypeId = await ensurePropertyType(
      tx,
      organization.id,
      'Boardinghouse',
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

    // No plan image: R2 is empty on a fresh install and the real Brickstone
    // plan is uploaded through the app at go-live. The units below still carry
    // their outlines, so the overlay lights up the moment that plan lands —
    // nothing to re-map, provided it is framed as described above.
    const floor = await tx.floor.create({
      data: {
        organizationId: organization.id,
        propertyId: property.id,
        level: 1,
        name: 'Ground Floor',
        planImageKey: null,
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
          rentCharges: singleRentCharge(MONTHLY_RENT),
          createdAt: data.startDate,
          ...data,
        },
      });

    // ── 101 · Juan Dela Cruz — settled, and the Stable badge ───────────────
    // Seven months paid a day or three *before* the due date, plus metered
    // utilities across the same span. This is the good-payer half of the
    // delinquency demo: the panel reads "Pays on or before the due date", the
    // lateness strip is all green, and the trend is flat.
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
    // Negative lateBy is an early payer — the words on his tenant card, now
    // visible as arithmetic on his profile.
    await billMonths(ctx, juanLease, MONTHLY_RENT, periods, today, [
      ...settledLate(DEMO_RENT_PATTERNS.stable),
      'auto',
    ]);

    // Six months of readings, climbing gently. Enough history for the panel's
    // "metered use" line to have a baseline to call normal — which is also
    // what an abandonment signal would have to fall away from.
    let juanKwh = 1420;
    let juanCubic = 210;
    for (const [index, period] of periods.slice(0, -1).entries()) {
      const from = addMonths(opened, index);
      const to = addMonths(opened, index + 1);
      const nextKwh = juanKwh + 88 + index * 3;
      const nextCubic = juanCubic + 9;
      await billUtility(
        ctx,
        juanLease,
        BillType.ELECTRICITY,
        period,
        electricity(from, to, juanKwh, nextKwh),
        dateOnly(addDays(rentDueDate(period, 5), -1)),
      );
      await billUtility(
        ctx,
        juanLease,
        BillType.WATER,
        period,
        water(from, to, juanCubic, nextCubic),
        dateOnly(addDays(rentDueDate(period, 5), -1)),
      );
      juanKwh = nextKwh;
      juanCubic = nextCubic;
    }

    // ── 102 · Maria Santos — high default risk, and chased ─────────────────
    // Paid for five months, slipping a little further each time, then stopped
    // for the last two. The high-risk half of the delinquency demo: two months
    // of rent outstanding and the oldest bill well past thirty days, so the
    // badge reads "High default risk" on the arrears rule rather than the
    // trend. Red on the dashboard, top of delinquency, and the SMS ladder
    // below is the trail the reminder job would have left behind.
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
    await billMonths(
      ctx,
      mariaLease,
      MONTHLY_RENT,
      periods,
      today,
      [...settledLate(DEMO_RENT_PATTERNS.highRisk), 'unpaid', 'unpaid'],
      { method: PaymentMethod.GCASH, referenceNo: 'GC-8842013' },
    );
    await billUtility(
      ctx,
      mariaLease,
      BillType.WATER,
      secondPeriod,
      water(opened, addMonths(opened, 1), 198, 213),
    );

    /** The older of her two open months — the one the ladder has been chasing. */
    const mariaChasedPeriod = periods[periods.length - 2];
    const overdueRent = await tx.bill.findFirst({
      where: {
        leaseId: mariaLease.id,
        type: BillType.RENT,
        billingPeriod: mariaChasedPeriod,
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
    // Dated from her own move-in rather than from the opening: the house has
    // been trading seven months, and a "three-month contract" signed on day one
    // would have expired four months ago.
    const anaStart = dateOnly(subMonths(today, 3));
    const ana = await createTenant({
      firstName: 'Ana',
      lastName: 'Reyes',
      email: 'ana.reyes@gmail.com',
      contactNo: '09204567890',
      notes: 'Short-term contract — asked to be reminded before it ends.',
      createdAt: anaStart,
    });
    const anaLease = await createLease({
      unitId: units['104'].id,
      tenantId: ana.id,
      startDate: anaStart,
      endDate: dateOnly(addDays(today, 12)),
      dueDay: 5,
      notes: 'Three-month contract. Renewal not yet discussed.',
    });
    await billMonths(ctx, anaLease, MONTHLY_RENT, periods, today, [], {
      method: PaymentMethod.GCASH,
      referenceNo: 'GC-9120744',
    });

    // ── 105 · Mark Anthony Bello — payment drift ───────────────────────────
    // The case the delinquency read exists for. Every one of these months was
    // paid, so he never appears on an arrears report and never triggers a
    // reminder — but the day he pays has walked from the 15th to the 8th of the
    // following month, and this month he has only managed ₱2,000 of ₱4,500.
    // Nothing here is overdue enough to be "high risk"; the badge is earned by
    // the *slope*, which is the thing a manager cannot see any other way.
    //
    // Dated from the opening so there are seven settled charges behind the
    // trend — three is the minimum before it will report at all.
    const markStart = dateOnly(periodOf(subMonths(today, MONTHS_TRADING)));
    const mark = await createTenant({
      firstName: 'Mark Anthony',
      lastName: 'Bello',
      email: 'ma.bello@gmail.com',
      contactNo: '09947639238',
      notes: 'Pays in two parts around his payroll dates. Slipping later each month.',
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
      [...settledLate(DEMO_RENT_PATTERNS.drift), { partial: 2000 }],
      { method: PaymentMethod.GCASH, referenceNo: 'GC-9330188' },
    );
    await billUtility(
      ctx,
      markLease,
      BillType.ELECTRICITY,
      thisPeriod,
      electricity(subDays(today, 33), subDays(today, 3), 880, 968),
    );

    // ── 106 · Benedicto Ocampo — moved out ─────────────────────────
    // A finished tenancy: the lease ran its term, rent settled, tenant
    // archived. Without one, "my former tenants" and "leases that have ended"
    // both come back empty on a fresh install, so neither the scope filter nor
    // the status filter has anything to prove itself on.
    const benStart = dateOnly(subMonths(today, 14));
    const ben = await createTenant({
      firstName: 'Benedicto',
      lastName: 'Ocampo',
      email: 'b.ocampo@gmail.com',
      contactNo: '09225551234',
      notes: 'Moved out at the end of his term. Deposit returned in full.',
      createdAt: benStart,
    });
    const benLease = await createLease({
      unitId: units['106'].id,
      tenantId: ben.id,
      startDate: benStart,
      endDate: dateOnly(subDays(today, 21)),
      dueDay: 5,
      notes: 'Completed a one-year term. Not renewed — relocated for work.',
    });
    // Every trading month; billRent skips the ones past his end date.
    await billMonths(ctx, benLease, MONTHLY_RENT, periods, today, [], {
      method: PaymentMethod.CASH,
    });
    await tx.tenant.update({ where: { id: ben.id }, data: { isArchived: true } });

    // ── 107, 108 · vacant ──────────────────────────────────────
    // Two rooms still to let, mapped on the plan and ready to lease from the
    // app. 107 is the oldest vacancy — empty since the doors opened, which is
    // what carries it past Kit's 30-day threshold.
  });

  console.log(`Opening data seeded for "${ORG_SLUG}".`);
  console.log(`  ${BOARDING_HOUSE} · 8 units on a mapped ground floor, 6 tenancies`);
  console.log('  101 settled · 102 overdue (chased by SMS) · 103 next month not yet due');
  console.log('  104 lease ending · 105 part-paid · 106 former tenant · 107/108 vacant');
  console.log('  Delinquency read: 101 Stable · 105 Payment drift · 102 High default risk');
  console.log('  Charge catalogue seeded; every lease carries an itemised rent breakdown.');
  console.log(
    '  No floor plan image — upload one for Ground Floor in the app. Outlines are already mapped,',
  );
  console.log('  positioned for that plan fitted to 16:9 (see planX in prisma/seeds/support.ts).');
}
