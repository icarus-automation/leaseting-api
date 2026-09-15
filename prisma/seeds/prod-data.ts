import { randomUUID } from 'node:crypto';

import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { BillStatus, BillType, LateFeeBasis, PaymentMethod, Prisma, TenantAccountStatus } from '@prisma/client';

import { addDaysUtc, rentDueDate } from '../../src/modules/bills/billing-period.util';
import { createCredentialUser } from '../../src/core/auth/provisioning';
import { ensureParkingFloor } from './parking-floor';
import { env } from '../../src/core/config/env.config';
import { prisma } from '../../src/core/database/prisma.client';
import { ensureDefaultChargeItems } from '../../src/modules/charge-items/charge-item.defaults';
import {
  DEMO_RENT_PATTERNS,
  ProviderCycle,
  RentState,
  SeedContext,
  billMonths,
  billUtility,
  dateOnly,
  electricity,
  ensureParkingCatalog,
  ensurePropertyType,
  monthsBefore,
  periodAfter,
  periodOf,
  seedReminderLadder,
  singleRentCharge,
  useOrganizationContext,
  water,
  yearsAfter,
} from './support';

/**
 * Production opening data for the organization created by prisma/seeds/index.ts.
 *
 * One boarding house, Brickstone, eight mapped units, with half a year of
 * trading behind it: rent settled, one tenant overdue and chased by text, one
 * part payment, one lease running out, Ace on Residence Care with open bills,
 * and two vacancies. Late fees are on (₱500 after five days, posted as Late
 * fee) with two sample bills on 102's unpaid rent. Bills, an organization
 * GCash destination, and portal logins are included so the admin app and
 * Residence Care can be used on day one.
 *
 * The floor plan is still uploaded through the app at go-live. The outlines
 * below were mapped against that drawing. A placeholder GCash QR is uploaded
 * to R2 when credentials are present, to be replaced in Settings with the real
 * one.
 *
 * Idempotent: the house fixture skips if the property already exists. Late-fee
 * settings and the two sample bills still land on a re-run (skipDuplicates).
 *
 * Run after prisma/seeds/index.ts, or use prisma/seeds/prod.ts which does both.
 */

/**
 * A run of settled months, each paid `lateBy` days after its due date.
 *
 * The patterns themselves live in support.ts beside the spec that asserts they
 * still land in three different bands. See DEMO_RENT_PATTERNS.
 */
function settledLate(pattern: readonly number[]): RentState[] {
  return pattern.map((lateBy) => ({ lateBy }));
}

export const ORG_SLUG = 'icarus-automation';
export const BOARDING_HOUSE = 'Brickstone Boarding House';
const DEPOSIT_MONTHS = 2;

/**
 * How far back the opening month sits, which puts six billed months on the
 * ledger counting the current one.
 *
 * Six rather than two, because the delinquency read needs a *pattern* to have
 * something to say. A tenant whose rent has slipped from the 5th to the 12th
 * to the 22nd is the case that feature exists for, and three months of ledger
 * cannot show it. Six is the shortest span that still leaves the trend room to
 * spare without burying the bills list.
 */
const MONTHS_SINCE_OPENING = 5;

/**
 * Asking rent per room, and why they differ.
 *
 * Every room in a boarding house is not the same room, and pricing them all
 * identically is the tell that a fixture was generated rather than observed.
 * The spread here is what a corner room with its own window is worth over an
 * inner one on the same floor.
 */
const UNIT_RENTS: Record<string, number> = {
  '101': 4800,
  '102': 4500,
  '103': 4500,
  '104': 5000,
  '105': 4200,
  '106': 4500,
  '107': 4200,
  '108': 5000,
};

/**
 * Unit outlines exactly as mapped in the app against the Ground Floor plan.
 *
 * Traced over the real drawing at its uploaded framing, so these are already in
 * the space the overlay reads: normalized 0-1 against that plan, stored
 * verbatim, and deliberately not perfect rectangles. The app is the authority
 * on its own geometry, so nothing here is re-derived or re-framed.
 */
const UNIT_OUTLINES: Record<string, Prisma.InputJsonValue> = {
  '101': {
    points: [
      [0.05469194826591178, 0.08895552367288379],
      [0.2176095848526957, 0.08895552367288379],
      [0.2176095848526958, 0.4376068866571018],
      [0.05469194826591178, 0.4376068866571018],
    ],
  },
  '102': {
    points: [
      [0.2293171184721152, 0.08752080344332855],
      [0.3978844725730234, 0.08752080344332855],
      [0.3986915750750412, 0.4376068866571018],
      [0.2301242209741329, 0.4361721664275466],
    ],
  },
  '103': {
    points: [
      [0.5867805798886393, 0.08752080344332855],
      [0.7626118565077072, 0.08752080344332855],
      [0.763418959009725, 0.4390416068866571],
      [0.5859734773866215, 0.4404763271162123],
    ],
  },
  '104': {
    points: [
      [0.7751264926291446, 0.08752080344332855],
      [0.9426207416208037, 0.08752080344332855],
      [0.9426207416208037, 0.4361721664275465],
      [0.7759335951311622, 0.4361721664275466],
    ],
  },
  '105': {
    points: [
      [0.053884845763894, 0.5438680057388808],
      [0.2184166873547135, 0.5424332855093257],
      [0.2176095848526957, 0.9100401721664275],
      [0.05469194826591176, 0.9100401721664275],
    ],
  },
  '106': {
    points: [
      [0.2293171184721152, 0.5424332855093257],
      [0.3978844725730234, 0.5424332855093258],
      [0.3986915750750412, 0.9100401721664277],
      [0.2293171184721152, 0.9114748923959829],
    ],
  },
  '107': {
    points: [
      [0.584359272382586, 0.5453027259684362],
      [0.7626118565077072, 0.5453027259684362],
      [0.7626118565077072, 0.9114748923959829],
      [0.5859734773866215, 0.9114748923959829],
    ],
  },
  '108': {
    points: [
      [0.77674069763318, 0.5424332855093257],
      [0.9434278441228215, 0.5438680057388809],
      [0.9434278441228214, 0.9086054519368725],
      [0.7751264926291446, 0.9100401721664277],
    ],
  },
};

/**
 * The house's Meralco bill for the last four months, newest last.
 *
 * Rate and total both move month to month, which is what actually happens: the
 * generation charge is re-set every billing cycle and the house uses more in
 * the hot months. Around twelve to thirteen pesos a kilowatt-hour is where a
 * Metro Manila residential bill has been sitting.
 */
const ELECTRICITY_CYCLES: ProviderCycle[] = [
  { rate: 12.03, totalConsumption: 1042 },
  { rate: 12.14, totalConsumption: 1105 },
  { rate: 12.58, totalConsumption: 1268 },
  { rate: 12.91, totalConsumption: 1342 },
];

/** 1x1 PNG. Replace with the real GCash QR in Settings after go-live. */
const SEED_QR_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

async function uploadSeedGcashQr(): Promise<string> {
  const key = `payment-destination-qr/${randomUUID()}.png`;
  const s3 = new S3Client({
    region: 'auto',
    endpoint: `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: env.R2_ACCESS_KEY_ID,
      secretAccessKey: env.R2_SECRET_ACCESS_KEY,
    },
  });
  await s3.send(
    new PutObjectCommand({
      Bucket: env.R2_BUCKET,
      Key: key,
      Body: SEED_QR_PNG,
      ContentType: 'image/png',
    }),
  );
  return key;
}

async function provisionResidenceCare(
  tx: Prisma.TransactionClient,
  organizationId: string,
  tenant: { id: string; firstName: string; lastName: string },
  email: string,
  password: string,
): Promise<void> {
  const normalized = email.trim().toLowerCase();
  const user = await createCredentialUser(tx, {
    name: `${tenant.firstName} ${tenant.lastName}`.trim(),
    email: normalized,
    password,
  });
  await tx.member.create({
    data: { organizationId, userId: user.id, role: 'tenant' },
  });
  await tx.tenantAccount.create({
    data: {
      organizationId,
      tenantId: tenant.id,
      userId: user.id,
      status: TenantAccountStatus.ACTIVE,
      mustChangePassword: false,
    },
  });
  await tx.tenant.update({
    where: { id: tenant.id },
    data: { email: normalized },
  });
}

export async function seedProdData(): Promise<void> {
  const organization = await prisma.organization.findUnique({ where: { slug: ORG_SLUG } });
  if (!organization) {
    throw new Error(`Organization "${ORG_SLUG}" not found. Run prisma/seeds/index.ts first.`);
  }

  const existing = await prisma.property.findFirst({
    where: { organizationId: organization.id, name: BOARDING_HOUSE },
    select: { id: true },
  });

  // Parking catalogue is independent of the Brickstone fixture. Run it even
  // when that fixture already exists, so a redeploy that adds vehicle types
  // and rate plans still lands them on an org that was seeded earlier.
  await prisma.$transaction(async (tx) => {
    await useOrganizationContext({ tx, organizationId: organization.id });
    await ensureParkingCatalog(tx, organization.id, dateOnly(new Date()));
  });
  console.log('Parking catalogue (vehicle types and rate plans) is in place.');

  if (existing) {
    console.log(`"${BOARDING_HOUSE}" is already seeded for "${ORG_SLUG}". Skipping the house fixture.`);
    // The gate fixture needs a property to bind a terminal to, so on a
    // re-run it lands here rather than in the block above.
    await seedParkingFloor(organization.id);
    await seedLateFeeDemoForOrg(organization.id);
    return;
  }

  const today = dateOnly(new Date());
  /**
   * The month the house opened, and every month it has traded since.
   *
   * Leases start on the first of a month so a settled pattern lines up with
   * the months one for one. Starting them mid-month silently drops the first
   * charge (its due date falls before the lease begins) and shifts every entry
   * in the pattern by one, which is how a "late on 7 of 7" tenant ends up with
   * a payment history nobody can reconcile against the report.
   */
  const opened = periodOf(monthsBefore(today, MONTHS_SINCE_OPENING));
  const periods = Array.from({ length: MONTHS_SINCE_OPENING + 1 }, (_, month) =>
    periodAfter(opened, month),
  );
  const thisPeriod = periods[periods.length - 1];

  let qrImageKey = 'payment-destination-qr/seed-gcash.png';
  try {
    qrImageKey = await uploadSeedGcashQr();
  } catch (error) {
    console.warn(
      'Could not upload the seed GCash QR to R2. Replace it in Settings after go-live.',
      error instanceof Error ? error.message : error,
    );
  }

  await prisma.$transaction(async (tx) => {
    const ctx: SeedContext = { tx, organizationId: organization.id };
    // Every table below is FORCE-RLS. In production the app role is not a
    // superuser, so without this the first insert fails its WITH CHECK policy.
    await useOrganizationContext(ctx);

    await ensureDefaultChargeItems(tx, organization.id, opened);
    await ensureParkingCatalog(tx, organization.id, opened);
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
    // their outlines, so the overlay lights up the moment that plan lands, with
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
          monthlyRent: UNIT_RENTS[unitNo],
          mapCoordinates,
          createdAt: opened,
        },
      });
    }

    await tx.paymentDestination.create({
      data: {
        organizationId: organization.id,
        displayName: 'Brickstone GCash',
        method: PaymentMethod.GCASH,
        accountName: 'Brickstone Boarding House',
        accountNumber: '09178000001',
        instructions: 'Send via GCash. Put your unit number in the message.',
        isEnabled: true,
        displayOrder: 0,
        propertyId: null,
        qrImageKey,
        createdAt: opened,
      },
    });

    const createTenant = (data: {
      firstName: string;
      lastName: string;
      email?: string;
      contactNo: string;
      notes?: string;
      createdAt: Date;
    }) => tx.tenant.create({ data: { organizationId: organization.id, ...data } });

    const createLease = (data: {
      unitNo: string;
      tenantId: string;
      startDate: Date;
      endDate: Date;
      dueDay: number;
      notes?: string;
    }) => {
      const { unitNo, ...rest } = data;
      const monthlyRent = UNIT_RENTS[unitNo];
      return tx.lease.create({
        data: {
          organizationId: organization.id,
          unitId: units[unitNo].id,
          monthlyRent,
          rentCharges: singleRentCharge(monthlyRent),
          createdAt: data.startDate,
          ...rest,
        },
      });
    };

    /**
     * One month of a room's electricity, priced off the house's own bill.
     *
     * `monthsBack` counts back from the current billing period, and indexes
     * ELECTRICITY_CYCLES from the same end, so a room's charge always uses the
     * rate the provider actually billed that month.
     */
    const billElectricity = (
      lease: { id: string; dueDay: number },
      monthsBack: number,
      previousReading: number,
      presentReading: number,
      paid: boolean,
    ) => {
      const period = periodAfter(thisPeriod, -monthsBack);
      const cycle = ELECTRICITY_CYCLES[ELECTRICITY_CYCLES.length - 1 - monthsBack];
      // Settled the day before it fell due, unless that day is still ahead of
      // us: a receipt dated in the future is not a receipt.
      const settledOn = addDaysUtc(rentDueDate(period, lease.dueDay), -1);
      return billUtility(
        ctx,
        lease,
        BillType.ELECTRICITY,
        period,
        electricity(period, periodAfter(period, 1), previousReading, presentReading, cycle),
        paid && settledOn <= today ? settledOn : undefined,
      );
    };

    // 101 Juan Dela Cruz, settled, and the Stable badge.
    // Half a year paid a day or three *before* the due date, plus metered
    // electricity across the last three months. This is the good-payer half of
    // the delinquency demo: the panel reads "Pays on or before the due date",
    // the lateness strip is all green, and the trend is flat.
    const juan = await createTenant({
      firstName: 'Juan',
      lastName: 'Dela Cruz',
      email: 'juan.delacruz@gmail.com',
      contactNo: '09171234567',
      notes: `Paid ${DEPOSIT_MONTHS} months deposit on move-in. Pays in cash, always early.`,
      createdAt: opened,
    });
    const juanLease = await createLease({
      unitNo: '101',
      tenantId: juan.id,
      startDate: opened,
      endDate: yearsAfter(opened, 1),
      dueDay: 5,
    });
    // Negative lateBy is an early payer, which is the words on his tenant card
    // now visible as arithmetic on his profile.
    await billMonths(ctx, juanLease, UNIT_RENTS['101'], periods, today, [
      ...settledLate(DEMO_RENT_PATTERNS.stable),
      'auto',
    ]);

    // Three months of readings on a room with a window aircon: up through the
    // hot spell, back down when the rains start. Three is the shortest run the
    // risk panel can call a baseline from, which is also what an abandonment
    // signal would have to fall away from.
    await billElectricity(juanLease, 3, 4218, 4382, true);
    await billElectricity(juanLease, 2, 4382, 4560, true);
    await billElectricity(juanLease, 1, 4560, 4711, true);
    await billUtility(
      ctx,
      juanLease,
      BillType.WATER,
      periodAfter(thisPeriod, -1),
      water(periodAfter(thisPeriod, -1), thisPeriod, 214, 220),
      addDaysUtc(rentDueDate(periodAfter(thisPeriod, -1), 5), -1),
    );
    await provisionResidenceCare(tx, organization.id, juan, 'juan.delacruz@gmail.com', 'juan101rent');

    // 102 Maria Santos, high default risk, and chased.
    // Paid for four months, slipping a little further each time, then stopped.
    // Everything she owes is recent and belongs to one story: two months of
    // rent and this month's electricity. The badge reads "High default risk"
    // on the arrears rule rather than on the trend, she is red on the
    // dashboard and top of delinquency, and the texts below are the trail the
    // reminder job would have left behind.
    const maria = await createTenant({
      firstName: 'Maria',
      lastName: 'Santos',
      email: 'maria.santos@gmail.com',
      contactNo: '09182345678',
      notes: 'Said she would settle after payday. Follow up.',
      createdAt: opened,
    });
    const mariaLease = await createLease({
      unitNo: '102',
      tenantId: maria.id,
      startDate: opened,
      endDate: yearsAfter(opened, 1),
      dueDay: 5,
    });
    await billMonths(
      ctx,
      mariaLease,
      UNIT_RENTS['102'],
      periods,
      today,
      [...settledLate(DEMO_RENT_PATTERNS.highRisk), 'unpaid', 'unpaid'],
      { method: PaymentMethod.GCASH, referenceNo: 'GC-8842013' },
    );
    // Fan and a rice cooker, no aircon, so a fraction of what 101 draws.
    await billElectricity(mariaLease, 0, 2864, 2956, false);

    /**
     * The chase log, on this month's rent.
     *
     * One bill's ladder, replayed in full and left to run out on its own
     * rather than truncated: four or five texts, which is a chase a person can
     * read at a glance. Her older unpaid month carries no log, the state you
     * get when texts were switched on part-way through, and the point of the
     * fixture is to show the ladder working, not to fill a panel with two
     * months of weekly nudges nobody scrolls through.
     */
    const chasedRent = await tx.bill.findFirst({
      where: {
        leaseId: mariaLease.id,
        type: BillType.RENT,
        billingPeriod: thisPeriod,
      },
      select: { id: true, dueDate: true },
    });
    if (chasedRent) {
      await seedReminderLadder(
        ctx,
        organization.name,
        {
          id: chasedRent.id,
          type: BillType.RENT,
          amount: UNIT_RENTS['102'],
          dueDate: chasedRent.dueDate,
        },
        { firstName: maria.firstName, contactNo: maria.contactNo },
        '102',
        0,
        today,
        // One undeliverable text, so the log is not uniformly clean.
        'OVERDUE_2',
      );
    }
    await provisionResidenceCare(tx, organization.id, maria, 'maria.santos@gmail.com', 'maria102rent');

    // 103 Jose Ramirez, paid up, next month already raised.
    // Rent is generated ahead of its due date, so an unpaid future bill is a
    // normal state, and it is the only thing that puts a figure in the
    // "not yet due" column whatever day of the month this is seeded on.
    const joseStart = addDaysUtc(today, -42);
    const jose = await createTenant({
      firstName: 'Jose',
      lastName: 'Ramirez',
      email: 'jose.ramirez@gmail.com',
      contactNo: '09193456789',
      createdAt: joseStart,
    });
    const joseLease = await createLease({
      unitNo: '103',
      tenantId: jose.id,
      startDate: joseStart,
      endDate: yearsAfter(joseStart, 1),
      dueDay: 10,
    });
    // Every month up to today settles on its due date, and next month's rent
    // is raised and waiting. No explicit states: the defaults already say that.
    await billMonths(ctx, joseLease, UNIT_RENTS['103'], [...periods, periodAfter(thisPeriod, 1)], today, [], {
      method: PaymentMethod.BANK_TRANSFER,
      referenceNo: 'BPI-449021',
    });
    await provisionResidenceCare(tx, organization.id, jose, 'jose.ramirez@gmail.com', 'jose103rent');

    // 104 Ana Reyes, lease running out.
    // A three-month contract that expires inside two weeks: the renewal
    // decision, and Kit's LEASE_EXPIRING trigger. Dated back from the day it
    // ends so the term really is three months, and her rent falls due on the
    // day she moved in, the way a short let usually runs.
    const anaEnd = addDaysUtc(today, 12);
    const anaStart = monthsBefore(anaEnd, 3);
    const ana = await createTenant({
      firstName: 'Ana',
      lastName: 'Reyes',
      email: 'ana.reyes@gmail.com',
      contactNo: '09204567890',
      notes: 'Short-term contract. Asked to be reminded before it ends.',
      createdAt: anaStart,
    });
    const anaLease = await createLease({
      unitNo: '104',
      tenantId: ana.id,
      startDate: anaStart,
      endDate: anaEnd,
      dueDay: anaStart.getUTCDate(),
      notes: 'Three-month contract. Renewal not yet discussed.',
    });
    await billMonths(ctx, anaLease, UNIT_RENTS['104'], periods, today, [], {
      method: PaymentMethod.GCASH,
      referenceNo: 'GC-9120744',
    });
    await provisionResidenceCare(tx, organization.id, ana, 'ana.reyes@gmail.com', 'ana104rent');

    // 105 Mark Anthony Bello, payment drift.
    // The case the delinquency read exists for. Every one of these months was
    // paid, so he never appears on an arrears report and never triggers a
    // reminder, but the day he pays has walked from the 5th to the end of the
    // month, and this month he has only managed part of the rent. Nothing here
    // is overdue enough to be "high risk". The badge is earned by the *slope*,
    // which is the thing a manager cannot see any other way.
    const mark = await createTenant({
      firstName: 'Mark Anthony',
      lastName: 'Bello',
      email: 'ma.bello@gmail.com',
      contactNo: '09947639238',
      notes: 'Pays in two parts around his payroll dates. Slipping later each month.',
      createdAt: opened,
    });
    const markLease = await createLease({
      unitNo: '105',
      tenantId: mark.id,
      startDate: opened,
      endDate: yearsAfter(opened, 1),
      dueDay: 5,
    });
    await billMonths(
      ctx,
      markLease,
      UNIT_RENTS['105'],
      periods,
      today,
      [...settledLate(DEMO_RENT_PATTERNS.drift), { partial: 2000 }],
      { method: PaymentMethod.GCASH, referenceNo: 'GC-9330188' },
    );
    await billElectricity(markLease, 1, 1976, 2064, true);
    await provisionResidenceCare(tx, organization.id, mark, 'ma.bello@gmail.com', 'mark105rent');

    // 106 Ace Pasiliao, Residence Care.
    // The mobile app needs a login and something real to pay, so this month's
    // rent, electricity and water are all open. Rent falls due on the 28th, so
    // he reads as a tenant a few days behind rather than a second arrears case
    // competing with 102 for the top of every report.
    const aceStart = periodOf(monthsBefore(today, 3));
    const ace = await createTenant({
      firstName: 'Ace Gabriel',
      lastName: 'Pasiliao',
      email: 'acegabriel0809@gmail.com',
      contactNo: '09178090809',
      notes: 'Residence Care tester. Pays via GCash.',
      createdAt: aceStart,
    });
    const aceLease = await createLease({
      unitNo: '106',
      tenantId: ace.id,
      startDate: aceStart,
      endDate: yearsAfter(aceStart, 1),
      dueDay: 28,
    });
    await billMonths(
      ctx,
      aceLease,
      UNIT_RENTS['106'],
      periods,
      today,
      periods.map((_, index) => (index === periods.length - 1 ? 'unpaid' : 'auto')),
      { method: PaymentMethod.GCASH, referenceNo: 'GC-ACE001' },
    );
    await billElectricity(aceLease, 0, 3391, 3534, false);
    await billUtility(
      ctx,
      aceLease,
      BillType.WATER,
      thisPeriod,
      water(thisPeriod, periodAfter(thisPeriod, 1), 168, 175),
    );
    await provisionResidenceCare(tx, organization.id, ace, 'acegabriel0809@gmail.com', 'pogingace');

    // 107 and 108 are vacant: two rooms still to let, mapped on the plan and
    // ready to lease from the app. 107 is the oldest vacancy, empty since the
    // doors opened, which is what carries it past Kit's 30-day threshold.
  });

  await seedParkingFloor(organization.id);
  await seedLateFeeDemoForOrg(organization.id);

  console.log(`Opening data seeded for "${ORG_SLUG}".`);
  console.log(`  ${BOARDING_HOUSE} · 8 units on a mapped ground floor, 6 tenancies`);
  console.log('  101 settled · 102 overdue (chased by text) · 103 next month not yet due');
  console.log('  104 lease ending · 105 part-paid · 106 Ace (Residence Care) · 107/108 vacant');
  console.log('  Delinquency read: 101 Stable · 105 Payment drift · 102 High default risk');
  console.log('  Rooms are priced 4,200 to 5,000 a month, and electricity is split off the house bill.');
  console.log('  Organization GCash destination seeded (replace the placeholder QR in Settings).');
  console.log('  Staff login: admin@leaseting.com / admin123');
  console.log('  Residence Care: acegabriel0809@gmail.com / pogingace');
  console.log('  Other portal logins: juan101rent · maria102rent · jose103rent · ana104rent · mark105rent');
  console.log('  Charge catalogue seeded, and every lease carries an itemised rent breakdown.');
  console.log('  Late fees on: ₱500 after 5 days, posted as Late fee. 102 Maria has two late-fee bills.');
  console.log(
    '  No floor plan image. Upload the Ground Floor plan in the app: outlines are already mapped',
  );
  console.log('  against it, so the overlay lights up as soon as that plan lands.');
}

const LATE_FEE_AMOUNT = new Prisma.Decimal('500.00');
const LATE_FEE_GRACE_DAYS = 5;
/** Maria in 102 is the overdue story. Two unpaid rents, two late-fee bills. */
const LATE_FEE_DEMO_UNIT = '102';

/**
 * Org late-fee rule plus two posted fees on 102's unpaid rent. Safe to re-run:
 * the rule upserts, and createMany skipDuplicates leaves existing fees alone.
 */
async function seedLateFeeDemoForOrg(organizationId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const ctx: SeedContext = { tx, organizationId };
    await useOrganizationContext(ctx);
    await ensureDefaultChargeItems(tx, organizationId);
    await seedLateFeeDemo(ctx, dateOnly(new Date()));
  });
  console.log('Late fees: org rule on (₱500 after 5 days as Late fee). 102 has up to two sample bills.');
}

async function seedLateFeeDemo(ctx: SeedContext, today: Date): Promise<void> {
  const chargeItem = await ctx.tx.chargeItem.findFirst({
    where: { name: 'Late fee', isArchived: false },
    select: { id: true, name: true, billType: true },
  });
  if (!chargeItem) return;

  await ctx.tx.lateFeeRule.upsert({
    where: { organizationId: ctx.organizationId },
    create: {
      organizationId: ctx.organizationId,
      isEnabled: true,
      graceDays: LATE_FEE_GRACE_DAYS,
      basis: LateFeeBasis.FIXED,
      fixedAmount: LATE_FEE_AMOUNT,
      percentRate: null,
      chargeItemId: chargeItem.id,
    },
    update: {
      isEnabled: true,
      graceDays: LATE_FEE_GRACE_DAYS,
      basis: LateFeeBasis.FIXED,
      fixedAmount: LATE_FEE_AMOUNT,
      percentRate: null,
      chargeItemId: chargeItem.id,
    },
  });

  const rents = await ctx.tx.bill.findMany({
    where: {
      type: BillType.RENT,
      status: BillStatus.UNPAID,
      lateFeeBill: { is: null },
      lease: { unit: { unitNo: LATE_FEE_DEMO_UNIT } },
    },
    orderBy: { dueDate: 'asc' },
    take: 2,
    select: { id: true, leaseId: true, dueDate: true },
  });

  const rows = rents.map((rent) => {
    const postedOn = addDaysUtc(rent.dueDate, LATE_FEE_GRACE_DAYS);
    const dueDate = postedOn > today ? today : postedOn;
    return {
      organizationId: ctx.organizationId,
      leaseId: rent.leaseId,
      type: chargeItem.billType,
      chargeName: chargeItem.name,
      amount: LATE_FEE_AMOUNT,
      dueDate,
      billingPeriod: null,
      sourceRentBillId: rent.id,
      createdAt: dueDate,
    };
  });
  if (rows.length === 0) return;
  await ctx.tx.bill.createMany({ data: rows, skipDuplicates: true });
}

/**
 * A parking gate with two months of trading behind it, so the Overview has a
 * floor to read and the gate reports have a period to cover before any handheld
 * exists. Skips itself once the organization has a terminal of its own.
 */
async function seedParkingFloor(organizationId: string): Promise<void> {
  await prisma.$transaction(
    async (tx) => {
      await useOrganizationContext({ tx, organizationId });
      await ensureParkingFloor(tx, organizationId);
    },
    // Two months of a working gate is a few hundred tills and stays, and the
    // RLS org id is set for the life of one transaction, so it cannot be split
    // into smaller ones. Prisma's five-second default would abort it halfway.
    { timeout: 180_000, maxWait: 30_000 },
  );
}
