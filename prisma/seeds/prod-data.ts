import { randomUUID } from 'node:crypto';

import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { BillType, PaymentMethod, Prisma, TenantAccountStatus } from '@prisma/client';
import { addDays, addMonths, addYears, subDays, subMonths } from 'date-fns';

import { rentDueDate } from '../../src/modules/bills/billing-period.util';
import { createCredentialUser } from '../../src/core/auth/provisioning';
import { env } from '../../src/core/config/env.config';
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
  singleRentCharge,
  periodOf,
  seedReminderLadder,
  useOrganizationContext,
  water,
} from './support';

/**
 * Production opening data for the organization created by prisma/seeds/index.ts.
 *
 * One boarding house — Brickstone, eight mapped units — with seven months of
 * trading: rent settled, one tenant overdue and chased by SMS, one part
 * payment, one lease running out, Ace on Residence Care with open bills, and
 * two vacancies. Bills, an organization GCash destination, and portal logins
 * are included so the admin app and Residence Care can be used on day one.
 *
 * The floor plan is still uploaded through the app at go-live — the outlines
 * below were mapped against that drawing. A placeholder GCash QR is uploaded
 * to R2 when credentials are present; replace it in Settings with the real one.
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
 * Unit outlines exactly as mapped in the app against the Ground Floor plan.
 *
 * Traced over the real drawing at its uploaded framing, so these are already in
 * the space the overlay reads — normalized 0-1 against that plan, stored
 * verbatim, and deliberately not perfect rectangles. The app is the authority on
 * its own geometry; nothing here is re-derived or re-framed.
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

/** 1×1 PNG — replace with the real GCash QR in Settings after go-live. */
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
    await provisionResidenceCare(tx, organization.id, juan, 'juan.delacruz@gmail.com', 'juan101rent');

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
    await provisionResidenceCare(tx, organization.id, maria, 'maria.santos@gmail.com', 'maria102rent');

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
    await provisionResidenceCare(tx, organization.id, jose, 'jose.ramirez@gmail.com', 'jose103rent');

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
    await provisionResidenceCare(tx, organization.id, ana, 'ana.reyes@gmail.com', 'ana104rent');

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
    await provisionResidenceCare(tx, organization.id, mark, 'ma.bello@gmail.com', 'mark105rent');

    // ── 106 · Ace Pasiliao — Residence Care ────────────────────────────────
    // Replaces the former-tenant fixture so the mobile app has a live unpaid
    // bill and a real login (acegabriel0809@gmail.com). Two open rent months
    // so Pay is not an empty state the first time someone opens the app.
    const aceStart = dateOnly(subMonths(today, 3));
    const ace = await createTenant({
      firstName: 'Ace Gabriel',
      lastName: 'Pasiliao',
      email: 'acegabriel0809@gmail.com',
      contactNo: '09178090809',
      notes: 'Residence Care tester. Pays via GCash.',
      createdAt: aceStart,
    });
    const aceLease = await createLease({
      unitId: units['106'].id,
      tenantId: ace.id,
      startDate: aceStart,
      endDate: dateOnly(addYears(aceStart, 1)),
      dueDay: 5,
    });
    await billMonths(
      ctx,
      aceLease,
      MONTHLY_RENT,
      periods,
      today,
      periods.map((_, index) => (index >= periods.length - 2 ? 'unpaid' : 'auto')),
      { method: PaymentMethod.GCASH, referenceNo: 'GC-ACE001' },
    );
    await provisionResidenceCare(tx, organization.id, ace, 'acegabriel0809@gmail.com', 'pogingace');

    // ── 107, 108 · vacant ──────────────────────────────────────
    // Two rooms still to let, mapped on the plan and ready to lease from the
    // app. 107 is the oldest vacancy — empty since the doors opened, which is
    // what carries it past Kit's 30-day threshold.
  });

  console.log(`Opening data seeded for "${ORG_SLUG}".`);
  console.log(`  ${BOARDING_HOUSE} · 8 units on a mapped ground floor, 6 tenancies`);
  console.log('  101 settled · 102 overdue (chased by SMS) · 103 next month not yet due');
  console.log('  104 lease ending · 105 part-paid · 106 Ace (Residence Care) · 107/108 vacant');
  console.log('  Delinquency read: 101 Stable · 105 Payment drift · 102 High default risk');
  console.log('  Organization GCash destination seeded (replace the placeholder QR in Settings).');
  console.log('  Staff login: admin@leaseting.com / admin123');
  console.log('  Residence Care: acegabriel0809@gmail.com / pogingace');
  console.log('  Other portal logins: juan101rent · maria102rent · jose103rent · ana104rent · mark105rent');
  console.log('  Charge catalogue seeded; every lease carries an itemised rent breakdown.');
  console.log(
    '  No floor plan image — upload the Ground Floor plan in the app. Outlines are already mapped',
  );
  console.log('  against it, so the overlay lights up as soon as that plan lands.');
}
