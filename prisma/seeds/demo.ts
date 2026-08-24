import 'dotenv/config';

import { BillStatus, BillType, PaymentMethod, Prisma } from '@prisma/client';
import { addDays, addMonths, addYears, subDays, subMonths } from 'date-fns';

import { prisma } from '../../src/core/database/prisma.client';
import { rentDueDate } from '../../src/modules/bills/billing-period.util';
import {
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
 * Demo content for the organization created by prisma/seeds/index.ts.
 * Run AFTER the base seed: `bun prisma/seeds/demo.ts`
 *
 * Models one boarding house that has been operating for two months, with every
 * state the app can render present somewhere: settled / due-soon / overdue /
 * part-paid bills, active / terminated / not-yet-started leases, mapped units,
 * and two different vacancies. Kit's nightly sweep finds four things wrong in
 * it, one of them urgent.
 *
 * Seeds no files — nothing is written to R2. The units carry their outlines, so
 * uploading a plan for the ground floor in the app makes the overlay appear.
 *
 * Everything is backdated — rows carry explicit createdAt values — so the
 * history reads as two months old rather than "all created this morning".
 */
const DEMO_ORG_SLUG = 'icarus-automation';

const BOARDING_HOUSE = 'Brickstone Boarding House';
const COURT = 'Mabini Court Apartments';

const MONTHLY_RENT = 4500;
/** The court is a step up the market — distinct figures keep the two readable apart. */
const COURT_RENT = 8500;
const DEPOSIT_MONTHS = 2;

/**
 * Unit outlines traced off prisma/assets/sample-floor.png — four bedrooms per
 * row either side of the central stair hall, each box covering its bedroom and
 * its ensuite. Arguments are normalized 0-1 against that source drawing; `planX`
 * re-frames them for the 16:9 plan the app now produces at upload.
 */
function rectangle(x: number, y: number, width: number, height: number): Prisma.InputJsonValue {
  const left = planX(x);
  const right = planX(x + width);
  return {
    points: [
      [left, y],
      [right, y],
      [right, y + height],
      [left, y + height],
    ],
  };
}

const UNIT_OUTLINES: Record<string, Prisma.InputJsonValue> = {
  '101': rectangle(0.019, 0.066, 0.189, 0.33),
  '102': rectangle(0.211, 0.066, 0.189, 0.33),
  '103': rectangle(0.6, 0.066, 0.189, 0.33),
  '104': rectangle(0.792, 0.066, 0.191, 0.33),
  '105': rectangle(0.019, 0.508, 0.189, 0.326),
  '106': rectangle(0.211, 0.508, 0.189, 0.326),
  '107': rectangle(0.6, 0.508, 0.189, 0.326),
  '108': rectangle(0.792, 0.508, 0.191, 0.326),
};

/** How one month of rent at the court ended up. */
type CourtRent =
  | 'on-time'
  /** Never settled — this is what ages into the receivables buckets. */
  | 'open'
  | { lateDays: number }
  | { partial: number };

interface CourtTenantSpec {
  unitNo: string;
  firstName: string;
  lastName: string;
  contactNo: string;
  dueDay: number;
  notes: string;
  /** Months of tenancy; bills before the lease starts are skipped. */
  monthsOfTenancy: number;
  /** Newest first — index 0 is the current month, 1 last month, and so on. */
  months: CourtRent[];
  /**
   * Raise next month's rent as well. Rent is generated ahead of its due date,
   * so an unpaid future bill is a normal state — and it is the only thing that
   * puts a figure in the report's "Not yet due" column on any day of the month.
   */
  billNextMonth?: boolean;
  method?: PaymentMethod;
  /** Simulates one undeliverable text, so the trail is not uniformly clean. */
  failReminderAt?: string;
}

/**
 * Six tenancies engineered to cover every aging bucket and every delinquency
 * tier at once, so the receivables reports have something truthful to show
 * before an organization has traded long enough to generate it naturally.
 *
 * Read down the list: pays-but-late, stopped paying, part-payer, one bad
 * month, just slipped, and spotless.
 */
const COURT_CAST: CourtTenantSpec[] = [
  {
    unitNo: '2A',
    firstName: 'Rosario',
    lastName: 'Villanueva',
    contactNo: '09171112233',
    dueDay: 5,
    notes: 'Always pays, always a week or two after payday. One nudge is usually enough.',
    monthsOfTenancy: 14,
    months: [
      'on-time',
      { lateDays: 11 },
      'on-time',
      { lateDays: 14 },
      'on-time',
      { lateDays: 9 },
      'on-time',
      { lateDays: 16 },
      'on-time',
      'on-time',
      { lateDays: 12 },
      'on-time',
      'on-time',
      'on-time',
    ],
    method: PaymentMethod.GCASH,
  },
  {
    unitNo: '2B',
    firstName: 'Teodoro',
    lastName: 'Alcantara',
    contactNo: '09182223344',
    dueDay: 5,
    notes: 'Stopped answering after the second reminder. Sent a demand letter — no reply yet.',
    monthsOfTenancy: 14,
    months: [
      'open',
      'open',
      'open',
      'open',
      'on-time',
      'on-time',
      { lateDays: 6 },
      'on-time',
      'on-time',
      'on-time',
      'on-time',
      'on-time',
      'on-time',
      'on-time',
    ],
    method: PaymentMethod.BANK_TRANSFER,
    failReminderAt: 'OVERDUE_5',
  },
  {
    unitNo: '2C',
    firstName: 'Grace',
    lastName: 'Lim',
    contactNo: '09173334455',
    dueDay: 10,
    notes: 'Pays what she can each month. Agreed to clear the balance over the next two.',
    monthsOfTenancy: 9,
    months: [
      'on-time',
      { lateDays: 8 },
      { partial: 3000 },
      { lateDays: 21 },
      'on-time',
      'on-time',
      'on-time',
      'on-time',
      'on-time',
    ],
    method: PaymentMethod.GCASH,
  },
  {
    unitNo: '2D',
    firstName: 'Benedicto',
    lastName: 'Ocampo',
    contactNo: '09194445566',
    dueDay: 5,
    notes: 'Between jobs since last quarter. Asked for a two-month grace period.',
    monthsOfTenancy: 9,
    months: [
      'open',
      { lateDays: 19 },
      { lateDays: 13 },
      'on-time',
      'on-time',
      'on-time',
      'on-time',
      'on-time',
      'on-time',
    ],
    method: PaymentMethod.CASH,
  },
  {
    unitNo: '2E',
    firstName: 'Corazon',
    lastName: 'Bautista',
    contactNo: '09205556677',
    dueDay: 1,
    notes: 'First month she has ever missed. Bank transfer bounced — resending.',
    monthsOfTenancy: 6,
    months: ['open', 'on-time', 'on-time', 'on-time', 'on-time', 'on-time'],
    method: PaymentMethod.BANK_TRANSFER,
  },
  {
    unitNo: '2F',
    firstName: 'Imelda',
    lastName: 'Ferrer',
    contactNo: '09386667788',
    dueDay: 5,
    notes: 'Settles the day the statement arrives. Never chased once.',
    monthsOfTenancy: 14,
    months: Array.from({ length: 14 }, () => 'on-time'),
    billNextMonth: true,
    method: PaymentMethod.BANK_TRANSFER,
  },
];

async function seedDemoData() {
  const organization = await prisma.organization.findUnique({ where: { slug: DEMO_ORG_SLUG } });
  if (!organization) {
    console.error(`Demo organization "${DEMO_ORG_SLUG}" not found. Run prisma/seeds/index.ts first.`);
    process.exit(1);
  }

  // Guarded per property rather than per organization, so a second demo
  // property can be added to an org that was seeded before it existed.
  const seeded = await prisma.property.findMany({
    where: { organizationId: organization.id },
    select: { name: true },
  });
  const seededNames = new Set(seeded.map((property) => property.name));

  if (seededNames.has(BOARDING_HOUSE) && seededNames.has(COURT)) {
    console.log(`Demo data already present for "${DEMO_ORG_SLUG}". Skipping.`);
    return;
  }

  const today = dateOnly(new Date());

  if (!seededNames.has(BOARDING_HOUSE)) {
    await seedBoardingHouse(organization, today);
  }
  if (!seededNames.has(COURT)) {
    await seedCourt(organization.id, today);
  }
}

/**
 * The original demo property: two months of trading with every unit state the
 * app can render present somewhere.
 */
async function seedBoardingHouse(organization: { id: string }, today: Date): Promise<void> {
  const opened = dateOnly(subMonths(today, 2));
  const firstPeriod = periodOf(opened);
  const secondPeriod = periodOf(addMonths(opened, 1));
  const thisPeriod = periodOf(today);
  /** Every month the house has traded. Leases self-skip the ones they predate. */
  const periods = [firstPeriod, secondPeriod, thisPeriod];

  await prisma.$transaction(async (tx) => {
    const ctx: SeedContext = { tx, organizationId: organization.id };
    await useOrganizationContext(ctx);

    await ensureChargeItems(tx, organization.id, opened);
    const boardingHouseTypeId = await ensurePropertyType(tx, organization.id, 'Boardinghouse', opened);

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
        // No plan image: seeds write nothing to R2. Upload one in the app to
        // see the outlines below light up.
        planImageKey: null,
        createdAt: opened,
      },
    });

    const units: Record<string, { id: string }> = {};
    for (const unitNo of Object.keys(UNIT_OUTLINES)) {
      units[unitNo] = await tx.unit.create({
        data: {
          organizationId: organization.id,
          propertyId: property.id,
          floorId: floor.id,
          unitNo,
          monthlyRent: MONTHLY_RENT,
          mapCoordinates: UNIT_OUTLINES[unitNo],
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
      terminatedAt?: Date;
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

    // ── 101 · Juan Dela Cruz — the model tenant ────────────────────────────
    // Everything settled, two months of clean history. The "nothing to chase"
    // baseline every other unit is read against.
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
      rentDueDate(secondPeriod, 5),
    );
    await billUtility(
      ctx,
      juanLease,
      BillType.WATER,
      secondPeriod,
      water(opened, addMonths(opened, 1), 210, 219),
      rentDueDate(secondPeriod, 5),
    );

    // ── 102 · Maria Santos — the overdue one ───────────────────────────────
    // First month paid, second month never came. This is what turns Kit's
    // face sad and puts a red count on the floating badge.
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
    // The middle month is the one she never settled — deliberately left open
    // so there is exactly one genuinely overdue tenant to find.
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

    // ── 103 · Jose Ramirez — due soon, not late ────────────────────────────
    // Moved in six weeks ago; this month's rent is open but still inside its
    // due date, so it must NOT read as overdue anywhere.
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
    await billMonths(ctx, joseLease, MONTHLY_RENT, periods, today, ['auto', 'auto', 'auto'], {
      method: PaymentMethod.BANK_TRANSFER,
      referenceNo: 'BPI-449021',
    });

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
    await billMonths(ctx, markLease, MONTHLY_RENT, periods, today, ['auto', 'auto', { partial: 2000 }], {
      method: PaymentMethod.GCASH,
      referenceNo: 'GC-9330188',
    });
    await billUtility(
      ctx,
      markLease,
      BillType.ELECTRICITY,
      thisPeriod,
      electricity(subDays(today, 33), subDays(today, 3), 880, 968),
    );

    // ── 106 · vacated 40 days ago ──────────────────────────────────────────
    // Liza's lease was terminated early, so the unit shows a lease history and
    // reads as idle. Kit counts the vacancy from the termination, not today.
    const liza = await createTenant({
      firstName: 'Liza',
      lastName: 'Manalo',
      email: 'liza.manalo@gmail.com',
      contactNo: '09228765432',
      notes: 'Moved out early — relocated for work. Deposit already returned.',
      createdAt: opened,
    });
    const lizaLease = await createLease({
      unitId: units['106'].id,
      tenantId: liza.id,
      startDate: opened,
      endDate: dateOnly(addYears(opened, 1)),
      dueDay: 5,
      terminatedAt: dateOnly(subDays(today, 40)),
      notes: 'Terminated early by mutual agreement.',
    });
    // Only the month she actually lived through — nothing is owed after a
    // termination, and RentBillingService skips terminated leases too.
    await billMonths(ctx, lizaLease, MONTHLY_RENT, [firstPeriod], today, ['auto']);

    // ── 107 · never let ────────────────────────────────────────────────────
    // Empty since the doors opened two months ago — the older, more expensive
    // vacancy, and the one Kit ranks above unit 106.

    // ── 108 · reserved, tenant moves in next week ──────────────────────────
    // Signed but not started: the unit is empty today yet must NOT be flagged
    // as idle, because the problem is already solved.
    const felixStart = dateOnly(addDays(today, 10));
    const felix = await createTenant({
      firstName: 'Felix',
      lastName: 'Aguilar',
      email: 'felix.aguilar@gmail.com',
      contactNo: '09387423930',
      notes: 'Contract signed, deposit paid. Keys on move-in day.',
      createdAt: subDays(today, 4),
    });
    await createLease({
      unitId: units['108'].id,
      tenantId: felix.id,
      startDate: felixStart,
      endDate: dateOnly(addYears(felixStart, 1)),
      dueDay: 1,
    });
  });

  console.log(`Demo data added to "${DEMO_ORG_SLUG}".`);
  console.log(`  ${BOARDING_HOUSE} · 8 units on a mapped ground floor`);
  console.log('  101 settled · 102 overdue · 103 due soon · 104 lease ending · 105 part-paid');
  console.log('  106 vacant 40d · 107 vacant since opening · 108 reserved (moves in +10d)');
  console.log('  No floor plan image — upload one for Ground Floor to render the mapped outlines.');
}
/**
 * The second demo property: a small apartment court with a year of billing
 * history behind it, built so the receivables reports land on real arrears
 * instead of an empty table. It also gives the property filter something to
 * actually filter — with one property in the org, that control does nothing.
 */
async function seedCourt(organizationId: string, today: Date): Promise<void> {
  const opened = dateOnly(subMonths(today, 15));
  const nextPeriod = periodOf(addMonths(today, 1));

  await prisma.$transaction(
    async (tx) => {
      const ctx: SeedContext = { tx, organizationId };
      await useOrganizationContext(ctx);
      const organization = await tx.organization.findUniqueOrThrow({
        where: { id: organizationId },
        select: { name: true },
      });

      await ensureChargeItems(tx, organizationId, opened);
      const apartmentTypeId = await ensurePropertyType(tx, organizationId, 'Apartment', opened);
      const property = await tx.property.create({
        data: {
          organizationId,
          name: COURT,
          propertyTypeId: apartmentTypeId,
          addressLine: '18 Mabini St.',
          city: 'Mandaluyong',
          createdAt: opened,
        },
      });
      const floor = await tx.floor.create({
        data: {
          organizationId,
          propertyId: property.id,
          level: 2,
          name: 'Second Floor',
          createdAt: opened,
        },
      });

      for (const spec of COURT_CAST) {
        const started = dateOnly(subMonths(today, spec.monthsOfTenancy));
        const unit = await tx.unit.create({
          data: {
            organizationId,
            propertyId: property.id,
            floorId: floor.id,
            unitNo: spec.unitNo,
            monthlyRent: COURT_RENT,
            createdAt: opened,
          },
        });
        const tenant = await tx.tenant.create({
          data: {
            organizationId,
            firstName: spec.firstName,
            lastName: spec.lastName,
            email: `${spec.firstName.toLowerCase()}.${spec.lastName.toLowerCase()}@gmail.com`,
            contactNo: spec.contactNo,
            notes: spec.notes,
            createdAt: started,
          },
        });
        const lease = await tx.lease.create({
          data: {
            organizationId,
            unitId: unit.id,
            tenantId: tenant.id,
            monthlyRent: COURT_RENT,
            rentCharges: singleRentCharge(COURT_RENT),
            startDate: started,
            endDate: dateOnly(addYears(started, 2)),
            dueDay: spec.dueDay,
            createdAt: started,
          },
        });

        const periods = spec.months.map((state, monthsAgo) => ({
          state,
          period: periodOf(subMonths(today, monthsAgo)),
        }));
        if (spec.billNextMonth) periods.unshift({ state: 'open', period: nextPeriod });

        for (const { state, period } of periods) {
          await billCourtMonth(ctx, organization.name, {
            lease: { id: lease.id, dueDay: spec.dueDay, startDate: started },
            tenant: { firstName: spec.firstName, contactNo: spec.contactNo },
            unitNo: spec.unitNo,
            period,
            state,
            today,
            method: spec.method,
            failReminderAt: spec.failReminderAt,
          });
        }
      }
    },
    { timeout: 120_000 },
  );

  console.log(`  ${COURT} · 6 units, ${COURT_CAST[0].monthsOfTenancy} months of billing history`);
  console.log('  2A chronic-but-paying · 2B deep arrears · 2C part-payer');
  console.log('  2D one bad quarter · 2E just slipped · 2F spotless (not-yet-due balance)');
  console.log('  Reminder ladder replayed over every bill that went past its due date.');
}

interface CourtMonthOptions {
  lease: { id: string; dueDay: number; startDate: Date };
  tenant: { firstName: string; contactNo: string };
  unitNo: string;
  period: Date;
  state: CourtRent;
  today: Date;
  method?: PaymentMethod;
  failReminderAt?: string;
}

/** One month of court rent, its payment, and the chase trail it earned. */
async function billCourtMonth(
  ctx: SeedContext,
  organizationName: string,
  options: CourtMonthOptions,
): Promise<void> {
  const { lease, period, today } = options;
  const dueDate = rentDueDate(period, lease.dueDay);
  if (dueDate < lease.startDate) return;

  // A month that has not reached its due date cannot have been settled yet,
  // whatever the fixture says — otherwise the current month seeds a receipt
  // dated in the future.
  const state: CourtRent = dueDate > today ? 'open' : options.state;
  const settledOn = settlementDate(state, dueDate);
  const paidSoFar = typeof state === 'object' && 'partial' in state ? state.partial : settledOn ? COURT_RENT : 0;
  const fullySettled = settledOn !== null && paidSoFar >= COURT_RENT;

  // Rent is raised a week ahead of its due date — but never dated after today,
  // or an "as of today" aging report would rule the bill into the future and
  // drop it from the very column it exists to populate.
  const raisedAt = subDays(dueDate, 7);
  const bill = await ctx.tx.bill.create({
    data: {
      organizationId: ctx.organizationId,
      leaseId: lease.id,
      type: BillType.RENT,
      amount: COURT_RENT,
      dueDate,
      billingPeriod: period,
      status: fullySettled ? BillStatus.PAID : BillStatus.UNPAID,
      paidAt: fullySettled ? settledOn : null,
      createdAt: raisedAt > today ? today : raisedAt,
    },
  });

  if (settledOn && paidSoFar > 0) {
    await ctx.tx.payment.create({
      data: {
        organizationId: ctx.organizationId,
        billId: bill.id,
        amount: paidSoFar,
        paidOn: dateOnly(settledOn),
        method: options.method ?? PaymentMethod.CASH,
        createdAt: settledOn,
      },
    });
  }

  // The ladder only ever runs against an open bill, and stops at settlement.
  const chaseUntil = fullySettled && settledOn ? settledOn : today;
  if (chaseUntil < subDays(dueDate, 3)) return;

  await seedReminderLadder(
    ctx,
    organizationName,
    { id: bill.id, type: BillType.RENT, amount: COURT_RENT, dueDate },
    options.tenant,
    options.unitNo,
    fullySettled ? 0 : paidSoFar,
    chaseUntil,
    options.failReminderAt,
  );
}

/** When the money landed, or null while the bill is still open. */
function settlementDate(state: CourtRent, dueDate: Date): Date | null {
  if (state === 'open') return null;
  if (state === 'on-time') return dueDate;
  if ('lateDays' in state) return addDays(dueDate, state.lateDays);
  // A part payment is dated a few days after the due date — the tenant paid
  // something once chased, just not all of it.
  return addDays(dueDate, 4);
}

seedDemoData()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
