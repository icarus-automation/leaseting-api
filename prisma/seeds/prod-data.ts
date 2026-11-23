import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import {
  AuditAction,
  AuditTargetType,
  BillStatus,
  BillType,
  ChargeItemSystemKey,
  LateFeeBasis,
  OnboardingStatus,
  PaymentDestinationType,
  PaymentMethod,
  PricingBasis,
  Prisma,
  PropertyMode,
  ResidentAccountStatus,
} from '@prisma/client';
import sharp from 'sharp';

import { billSourceOf, billSourceUnitWhere } from '../../src/modules/bills/bill-source';
import { billLabel } from '../../src/modules/bills/bill-type-labels.const';
import { addDaysUtc, rentDueDate } from '../../src/modules/bills/billing-period.util';
import { createCredentialUser } from '../../src/core/auth/provisioning';
import { env } from '../../src/core/config/env.config';
import { resolveLeaseUtilityBilling, type LeaseUtilityBilling } from '../../src/modules/leases/lease-utility-billing.util';
import { deleteResidentLogin } from '../../src/modules/portal/portal-account.service';
import { DELETED_BY_TENANT } from '../../src/modules/residents/resident-access-words';
import { ensureParkingFloor } from './parking-floor';
import { seedPrivacyNotice } from './privacy';
import { prisma } from '../../src/core/database/prisma.client';
import { ensureDefaultChargeItems } from '../../src/modules/charge-items/charge-item.defaults';
import { snapshotLeaseRent, viewUnitRent, type UnitPricingInput } from '../../src/modules/properties/rent-pricing';
import {
  DEMO_RENT_DUE_OFFSET_DAYS,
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

function settledLate(pattern: readonly number[]): RentState[] {
  return pattern.map((lateBy) => ({ lateBy }));
}

/**
 * The meter usage a utility bill for `billingPeriod` covers: the month before
 * it, read on the 1st. A reading never lands after today, so the utility run
 * carries a real previous reading date forward.
 */
function usagePeriod(billingPeriod: Date): [Date, Date] {
  return [periodAfter(billingPeriod, -1), billingPeriod];
}

function billingPeriodsThrough(firstPeriod: Date, dueDate: Date): Date[] {
  const lastPeriod = periodOf(dueDate);
  const monthCount =
    (lastPeriod.getUTCFullYear() - firstPeriod.getUTCFullYear()) * 12 +
    lastPeriod.getUTCMonth() -
    firstPeriod.getUTCMonth();
  if (monthCount < 0) throw new Error('The final billing period cannot be before the first period');
  return Array.from({ length: monthCount + 1 }, (_, month) => periodAfter(firstPeriod, month));
}

function rentStatesEndingWith(
  periods: Date[],
  historyPattern: readonly number[],
  latestState: RentState,
): RentState[] {
  const history = settledLate(historyPattern);
  const historicalPeriodCount = periods.length - 1;
  const patternOffset = historicalPeriodCount - history.length;

  return periods.map((_, index) => {
    if (index === periods.length - 1) return latestState;
    const patternIndex = index - patternOffset;
    return patternIndex >= 0 ? history[patternIndex] : 'auto';
  });
}

export const ORG_SLUG = 'icarus-automation';
export const BOARDING_HOUSE = 'Brickstone Boarding House';

const MONTHS_SINCE_OPENING = 5;

/** The first of the month the house opened. The starter privacy notice dates from it. */
export function seedOpeningDay(today: Date = dateOnly(new Date())): Date {
  return periodOf(monthsBefore(today, MONTHS_SINCE_OPENING));
}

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

const BRICKSTONE_RATE = new Prisma.Decimal(200);

const UNIT_PRICING: Record<string, Omit<UnitPricingInput, 'defaultRatePerSqm'>> = {
  '101': { pricingBasis: PricingBasis.FIXED, floorAreaSqm: null, ratePerSqmOverride: null },
  '102': { pricingBasis: PricingBasis.FIXED, floorAreaSqm: null, ratePerSqmOverride: null },
  '103': { pricingBasis: PricingBasis.FIXED, floorAreaSqm: new Prisma.Decimal('22.5'), ratePerSqmOverride: null },
  '104': { pricingBasis: PricingBasis.PER_SQM, floorAreaSqm: new Prisma.Decimal(25), ratePerSqmOverride: null },
  '105': { pricingBasis: PricingBasis.FIXED, floorAreaSqm: null, ratePerSqmOverride: null },
  '106': {
    pricingBasis: PricingBasis.PER_SQM,
    floorAreaSqm: new Prisma.Decimal(30),
    ratePerSqmOverride: new Prisma.Decimal(150),
  },
  '107': { pricingBasis: PricingBasis.PER_SQM, floorAreaSqm: new Prisma.Decimal(21), ratePerSqmOverride: null },
  '108': {
    pricingBasis: PricingBasis.PER_SQM,
    floorAreaSqm: new Prisma.Decimal('45.5'),
    ratePerSqmOverride: new Prisma.Decimal(650),
  },
};

const LEASED_UNIT_NOS = ['102', '103', '104', '105', '106', '107'] as const;

function brickstonePricing(unitNo: string): UnitPricingInput {
  const row = UNIT_PRICING[unitNo];
  if (!row) throw new Error(`Missing per-sqm seed pricing for unit ${unitNo}`);
  return { ...row, defaultRatePerSqm: BRICKSTONE_RATE };
}

function assertBrickstoneRentSeed(): void {
  const computed = viewUnitRent(brickstonePricing('108')).computedMonthlyRent;
  if (computed !== 29575) {
    throw new Error(`Unit 108 computedMonthlyRent is ${computed}, expected 29575`);
  }
  for (const unitNo of LEASED_UNIT_NOS) {
    const offered = new Prisma.Decimal(UNIT_RENTS[unitNo]);
    const snapshot = snapshotLeaseRent(brickstonePricing(unitNo), offered);
    if (!snapshot.monthlyRent.equals(offered)) {
      throw new Error(
        `Seeded lease for unit ${unitNo} snapshot monthlyRent ${snapshot.monthlyRent.toFixed()} does not equal UNIT_RENTS ${UNIT_RENTS[unitNo]}`,
      );
    }
  }
}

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

const ELECTRICITY_CYCLES: ProviderCycle[] = [
  { rate: 12.03, totalConsumption: 1042 },
  { rate: 12.14, totalConsumption: 1105 },
  { rate: 12.58, totalConsumption: 1268 },
  { rate: 12.91, totalConsumption: 1342 },
];

const SEED_MAYA_QR_PATH = join(process.cwd(), 'prisma', 'seeds', 'assets', 'maya-qr.png');

const SEED_BDO_ACCOUNT = { accountName: 'Brickstone Boarding House', accountNumber: '0034 5678 9012' };
const SEED_USDT_WALLET = { network: 'TRC20', walletAddress: 'TQ5n8Lxk2VbP7sWm3hRfYd9cJ1aE6uZoKt' };

/**
 * A plainly labelled stand-in for destinations the seed has no real QR for, so nobody
 * mistakes it for a scannable code. Staff replace it from the destination's Edit.
 */
async function sampleQrPng(label: string): Promise<Buffer> {
  const finder = (x: number, y: number) =>
    `<rect x="${x}" y="${y}" width="84" height="84" fill="#111"/>` +
    `<rect x="${x + 12}" y="${y + 12}" width="60" height="60" fill="#fff"/>` +
    `<rect x="${x + 24}" y="${y + 24}" width="36" height="36" fill="#111"/>`;
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="360" height="360">' +
    '<rect width="360" height="360" fill="#fff"/>' +
    finder(24, 24) +
    finder(252, 24) +
    finder(24, 252) +
    '<text x="180" y="176" font-family="Arial, sans-serif" font-size="22" font-weight="700" text-anchor="middle" fill="#111">Sample QR</text>' +
    `<text x="180" y="206" font-family="Arial, sans-serif" font-size="16" text-anchor="middle" fill="#555">${label}</text>` +
    '</svg>';
  return sharp(Buffer.from(svg)).png().toBuffer();
}

/** Each destination gets its own object: replacing one QR deletes only that destination's image. */
async function uploadSeedQr(name: string, body: Buffer): Promise<string> {
  const key = `payment-destination-qr/${name}-${randomUUID()}.png`;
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
      Body: body,
      ContentType: 'image/png',
    }),
  );
  return key;
}

/** `mustChangePassword` makes `password` a temporary one, as staff hand out on activation. */
async function provisionResidenceCare(
  tx: Prisma.TransactionClient,
  organizationId: string,
  resident: { id: string; firstName: string; lastName: string },
  email: string,
  password: string,
  options: { mustChangePassword?: boolean } = {},
): Promise<{ id: string; name: string; email: string }> {
  const normalized = email.trim().toLowerCase();
  const user = await createCredentialUser(tx, {
    name: `${resident.firstName} ${resident.lastName}`.trim(),
    email: normalized,
    password,
  });
  await tx.member.create({
    data: { organizationId, userId: user.id, role: 'resident' },
  });
  await tx.residentAccount.create({
    data: {
      organizationId,
      residentId: resident.id,
      userId: user.id,
      status: ResidentAccountStatus.ACTIVE,
      mustChangePassword: options.mustChangePassword ?? false,
    },
  });
  await tx.resident.update({
    where: { id: resident.id },
    data: { email: normalized },
  });
  return { id: user.id, name: user.name, email: user.email };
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

  await prisma.$transaction(async (tx) => {
    await useOrganizationContext({ tx, organizationId: organization.id });
    await ensureParkingCatalog(tx, organization.id, dateOnly(new Date()));
  });
  console.log('Parking catalogue (vehicle types and rate plans) is in place.');

  if (existing) {
    console.log(`"${BOARDING_HOUSE}" is already seeded for "${ORG_SLUG}". Skipping the house fixture.`);
    await seedParkingFloor(organization.id);
    await seedLateFeeDemoForOrg(organization.id);
    return;
  }

  const today = dateOnly(new Date());
  const opened = seedOpeningDay(today);
  const demoRentDueDates = {
    maria: addDaysUtc(today, DEMO_RENT_DUE_OFFSET_DAYS.mariaOverdue),
    lauren: addDaysUtc(today, DEMO_RENT_DUE_OFFSET_DAYS.laurenPaid),
    ana: addDaysUtc(today, DEMO_RENT_DUE_OFFSET_DAYS.anaDueSoon),
    mark: addDaysUtc(today, DEMO_RENT_DUE_OFFSET_DAYS.markPartPaid),
    ace: addDaysUtc(today, DEMO_RENT_DUE_OFFSET_DAYS.aceDueToday),
    rafael: addDaysUtc(today, DEMO_RENT_DUE_OFFSET_DAYS.rafaelDueSoon),
  };

  const qrImageKeys = {
    maya: await uploadSeedQr('maya', await readFile(SEED_MAYA_QR_PATH)),
    bdo: await uploadSeedQr('bdo', await sampleQrPng('BDO · replace in Edit')),
    usdt: await uploadSeedQr('usdt', await sampleQrPng('USDT · replace in Edit')),
  };

  const actor = await requireSeedOwner();

  await prisma.$transaction(async (tx) => {
    const ctx: SeedContext = { tx, organizationId: organization.id };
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
        mode: PropertyMode.RENTAL,
        defaultRatePerSqm: BRICKSTONE_RATE,
        createdAt: opened,
      },
    });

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

    assertBrickstoneRentSeed();

    const units: Record<string, { id: string }> = {};
    for (const [unitNo, mapCoordinates] of Object.entries(UNIT_OUTLINES)) {
      const pricing = brickstonePricing(unitNo);
      units[unitNo] = await tx.unit.create({
        data: {
          organizationId: organization.id,
          propertyId: property.id,
          floorId: floor.id,
          unitNo,
          monthlyRent: UNIT_RENTS[unitNo],
          pricingBasis: pricing.pricingBasis,
          floorAreaSqm: pricing.floorAreaSqm,
          ratePerSqmOverride: pricing.ratePerSqmOverride,
          mapCoordinates,
          createdAt: opened,
        },
      });
    }

    // Organization fallbacks, one of each destination type: residents of every property see them.
    const destinationBase = { organizationId: organization.id, isEnabled: true, propertyId: null, createdAt: opened };
    const maya = await tx.paymentDestination.create({
      data: {
        ...destinationBase,
        displayName: 'Brickstone Maya',
        type: PaymentDestinationType.E_WALLET,
        providerName: 'Maya',
        accountName: 'Ace Gabriel Pasiliao',
        accountNumber: '09917897907',
        instructions: null,
        displayOrder: 0,
        qrImageKey: qrImageKeys.maya,
      },
    });
    const bdo = await tx.paymentDestination.create({
      data: {
        ...destinationBase,
        displayName: 'BDO Savings',
        type: PaymentDestinationType.BANK_TRANSFER,
        providerName: 'BDO',
        ...SEED_BDO_ACCOUNT,
        instructions: 'Use your unit number as the transfer note.',
        displayOrder: 1,
        qrImageKey: qrImageKeys.bdo,
      },
    });
    const usdt = await tx.paymentDestination.create({
      data: {
        ...destinationBase,
        displayName: 'USDT (TRC20)',
        type: PaymentDestinationType.CRYPTO,
        providerName: 'USDT',
        ...SEED_USDT_WALLET,
        instructions: 'Send USDT on the TRC20 network only. Other networks are lost.',
        displayOrder: 2,
        qrImageKey: qrImageKeys.usdt,
      },
    });

    const createResident = (data: {
      firstName: string;
      lastName: string;
      email?: string;
      contactNo: string;
      notes?: string;
      createdAt: Date;
    }) => tx.resident.create({ data: { organizationId: organization.id, ...data } });

    const createLease = (data: {
      unitNo: string;
      residentId: string;
      startDate: Date;
      endDate: Date;
      dueDay: number;
      notes?: string;
      utilityBilling?: Partial<LeaseUtilityBilling>;
    }) => {
      const { unitNo, utilityBilling, ...rest } = data;
      const offered = new Prisma.Decimal(UNIT_RENTS[unitNo]);
      const snapshot = snapshotLeaseRent(brickstonePricing(unitNo), offered);
      if (!snapshot.monthlyRent.equals(offered)) {
        throw new Error(
          `Seeded lease for unit ${unitNo} snapshot monthlyRent ${snapshot.monthlyRent.toFixed()} does not equal UNIT_RENTS ${UNIT_RENTS[unitNo]}`,
        );
      }
      return tx.lease.create({
        data: {
          organizationId: organization.id,
          unitId: units[unitNo].id,
          monthlyRent: snapshot.monthlyRent,
          rentPricingBasis: snapshot.rentPricingBasis,
          rentFloorAreaSqm: snapshot.rentFloorAreaSqm,
          rentRatePerSqm: snapshot.rentRatePerSqm,
          rentCharges: singleRentCharge(UNIT_RENTS[unitNo]),
          createdAt: data.startDate,
          ...resolveLeaseUtilityBilling(property, utilityBilling),
          ...rest,
        },
      });
    };

    const billElectricity = (
      lease: { id: string; residentId: string; dueDay: number },
      period: Date,
      cycle: ProviderCycle,
      previousReading: number,
      presentReading: number,
      paid: boolean,
    ) => {
      const settledOn = addDaysUtc(rentDueDate(period, lease.dueDay), -1);
      return billUtility(
        ctx,
        lease,
        BillType.ELECTRICITY,
        period,
        electricity(...usagePeriod(period), previousReading, presentReading, cycle),
        paid && settledOn <= today ? settledOn : undefined,
      );
    };

    const maria = await createResident({
      firstName: 'Maria',
      lastName: 'Santos',
      email: 'maria.santos@gmail.com',
      contactNo: '09182345678',
      notes: 'Said she would settle after payday. Follow up.',
      createdAt: opened,
    });
    const mariaLease = await createLease({
      unitNo: '102',
      residentId: maria.id,
      startDate: opened,
      endDate: yearsAfter(opened, 1),
      dueDay: demoRentDueDates.maria.getUTCDate(),
    });
    const mariaPeriods = billingPeriodsThrough(opened, demoRentDueDates.maria);
    await billMonths(
      ctx,
      mariaLease,
      UNIT_RENTS['102'],
      mariaPeriods,
      today,
      rentStatesEndingWith(mariaPeriods, DEMO_RENT_PATTERNS.late, 'unpaid'),
      { method: PaymentMethod.ONLINE, destinationId: maya.id, referenceNo: 'MAYA-8842013' },
    );
    const mariaPeriod = periodOf(demoRentDueDates.maria);
    await billElectricity(
      mariaLease,
      mariaPeriod,
      ELECTRICITY_CYCLES[ELECTRICITY_CYCLES.length - 1],
      2864,
      2956,
      false,
    );

    const chasedRent = await tx.bill.findFirst({
      where: {
        leaseId: mariaLease.id,
        type: BillType.RENT,
        billingPeriod: mariaPeriod,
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
        'OVERDUE_1',
      );
    }
    const mariaLogin = await provisionResidenceCare(tx, organization.id, maria, 'maria.santos@gmail.com', 'maria102rent');

    const laurenStart = addDaysUtc(today, -42);
    const lauren = await createResident({
      firstName: 'Lauren',
      lastName: 'Tan',
      email: 'lauren.tan@gmail.com',
      contactNo: '09193456789',
      createdAt: laurenStart,
    });
    const laurenLease = await createLease({
      unitNo: '103',
      residentId: lauren.id,
      startDate: laurenStart,
      endDate: yearsAfter(laurenStart, 1),
      dueDay: demoRentDueDates.lauren.getUTCDate(),
      notes: 'Unit 103 has its own prepaid electric meter. Leaseting bills water only.',
      utilityBilling: { billsElectricity: false },
    });
    const laurenPeriods = billingPeriodsThrough(opened, demoRentDueDates.lauren);
    await billMonths(
      ctx,
      laurenLease,
      UNIT_RENTS['103'],
      laurenPeriods,
      today,
      rentStatesEndingWith(laurenPeriods, DEMO_RENT_PATTERNS.stable, { lateBy: -1 }),
      { method: PaymentMethod.ONLINE, destinationId: bdo.id, referenceNo: 'BDO-449021' },
    );
    const laurenLogin = await provisionResidenceCare(
      tx,
      organization.id,
      lauren,
      'lauren.tan@gmail.com',
      'lauren103rent',
    );

    const anaEnd = addDaysUtc(today, 12);
    const anaStart = monthsBefore(anaEnd, 3);
    const ana = await createResident({
      firstName: 'Ana',
      lastName: 'Reyes',
      email: 'ana.reyes@gmail.com',
      contactNo: '09204567890',
      notes: 'Short-term contract. Asked to be reminded before it ends.',
      createdAt: anaStart,
    });
    const anaLease = await createLease({
      unitNo: '104',
      residentId: ana.id,
      startDate: anaStart,
      endDate: anaEnd,
      dueDay: demoRentDueDates.ana.getUTCDate(),
      notes: 'Three-month contract. Renewal not yet discussed. Water is included in the rent.',
      utilityBilling: { billsWater: false },
    });
    const anaPeriods = billingPeriodsThrough(opened, demoRentDueDates.ana);
    await billMonths(
      ctx,
      anaLease,
      UNIT_RENTS['104'],
      anaPeriods,
      today,
      rentStatesEndingWith(anaPeriods, [], 'unpaid'),
      { method: PaymentMethod.CHECK, check: { bank: 'BPI', numberPrefix: 'CHK-' } },
    );
    const anaLogin = await provisionResidenceCare(tx, organization.id, ana, 'ana.reyes@gmail.com', 'ana104rent');

    const mark = await createResident({
      firstName: 'Mark Anthony',
      lastName: 'Bello',
      email: 'ma.bello@gmail.com',
      contactNo: '09947639238',
      notes: 'Pays in two parts around his payroll dates. Slipping later each month.',
      createdAt: opened,
    });
    const markLease = await createLease({
      unitNo: '105',
      residentId: mark.id,
      startDate: opened,
      endDate: yearsAfter(opened, 1),
      dueDay: demoRentDueDates.mark.getUTCDate(),
    });
    const markPeriods = billingPeriodsThrough(opened, demoRentDueDates.mark);
    await billMonths(
      ctx,
      markLease,
      UNIT_RENTS['105'],
      markPeriods,
      today,
      rentStatesEndingWith(markPeriods, DEMO_RENT_PATTERNS.drift, { partial: 2000 }),
      { method: PaymentMethod.ONLINE, destinationId: usdt.id, referenceNo: 'TRX-9330188' },
    );
    await billElectricity(
      markLease,
      periodAfter(periodOf(demoRentDueDates.mark), -1),
      ELECTRICITY_CYCLES[ELECTRICITY_CYCLES.length - 2],
      1976,
      2064,
      true,
    );
    // Mark has not signed in yet: his password is the temporary one staff gave him.
    const markLogin = await provisionResidenceCare(tx, organization.id, mark, 'ma.bello@gmail.com', 'mark105rent', {
      mustChangePassword: true,
    });

    const aceStart = periodOf(monthsBefore(today, 3));
    const ace = await createResident({
      firstName: 'Ace Gabriel',
      lastName: 'Pasiliao',
      email: 'acegabriel0809@gmail.com',
      contactNo: '09178090809',
      notes: 'Residence Care tester. Pays via Maya.',
      createdAt: aceStart,
    });
    const aceLease = await createLease({
      unitNo: '106',
      residentId: ace.id,
      startDate: aceStart,
      endDate: yearsAfter(aceStart, 1),
      dueDay: demoRentDueDates.ace.getUTCDate(),
    });
    const acePeriods = billingPeriodsThrough(opened, demoRentDueDates.ace);
    await billMonths(
      ctx,
      aceLease,
      UNIT_RENTS['106'],
      acePeriods,
      today,
      rentStatesEndingWith(acePeriods, [], 'unpaid'),
      { method: PaymentMethod.ONLINE, destinationId: maya.id, referenceNo: 'MAYA-ACE001' },
    );
    const acePeriod = periodOf(demoRentDueDates.ace);
    await billElectricity(
      aceLease,
      acePeriod,
      ELECTRICITY_CYCLES[ELECTRICITY_CYCLES.length - 1],
      3391,
      3534,
      false,
    );
    await billUtility(
      ctx,
      aceLease,
      BillType.WATER,
      acePeriod,
      water(...usagePeriod(acePeriod), 168, 175),
    );
    const aceLogin = await provisionResidenceCare(tx, organization.id, ace, 'acegabriel0809@gmail.com', 'pogingace');

    // Rafael used Residence Care, then deleted his app account (below, after
    // his consents). Started after Ace so the parking demo keeps its holders.
    const rafaelStart = periodOf(monthsBefore(today, 2));
    const rafael = await createResident({
      firstName: 'Rafael',
      lastName: 'Domingo',
      email: 'rafael.domingo@gmail.com',
      contactNo: '09171230107',
      notes: 'Pays a few days early, online to Maya.',
      createdAt: rafaelStart,
    });
    const rafaelLease = await createLease({
      unitNo: '107',
      residentId: rafael.id,
      startDate: rafaelStart,
      endDate: yearsAfter(rafaelStart, 1),
      dueDay: demoRentDueDates.rafael.getUTCDate(),
    });
    const rafaelPeriods = billingPeriodsThrough(rafaelStart, demoRentDueDates.rafael);
    await billMonths(
      ctx,
      rafaelLease,
      UNIT_RENTS['107'],
      rafaelPeriods,
      today,
      rentStatesEndingWith(rafaelPeriods, DEMO_RENT_PATTERNS.stable, 'unpaid'),
      { method: PaymentMethod.ONLINE, destinationId: maya.id, referenceNo: 'MAYA-RD0107' },
    );
    const rafaelLogin = await provisionResidenceCare(
      tx,
      organization.id,
      rafael,
      'rafael.domingo@gmail.com',
      'rafael107rent',
    );

    // Version 2 came out 20 days ago. Maria, Ana, and Ace agreed to it in
    // Residence Care; Lauren agreed only to version 1, so her next open asks
    // again; Mark has only the form staff attested at move-in, and meets the
    // notice after his first password change.
    const at = (day: Date, hourUtc: number) => new Date(day.getTime() + hourUtc * 60 * 60 * 1000);
    await seedPrivacyNotice(ctx, {
      organization,
      owner: actor,
      propertyId: property.id,
      revisedAt: daysBefore(today, 20, 3),
      tenants: [
        {
          resident: maria,
          login: mariaLogin,
          movedInAt: at(opened, 2),
          agreedInApp: { 1: at(addDaysUtc(opened, 2), 3), 2: daysBefore(today, 18, 4) },
        },
        {
          resident: lauren,
          login: laurenLogin,
          movedInAt: at(laurenStart, 2),
          agreedInApp: { 1: at(addDaysUtc(laurenStart, 1), 5) },
        },
        {
          resident: ana,
          login: anaLogin,
          movedInAt: at(anaStart, 2),
          agreedInApp: { 1: at(addDaysUtc(anaStart, 3), 1), 2: daysBefore(today, 19, 6) },
        },
        { resident: mark, login: markLogin, movedInAt: at(opened, 4), agreedInApp: {} },
        {
          resident: ace,
          login: aceLogin,
          movedInAt: at(aceStart, 2),
          agreedInApp: { 1: at(addDaysUtc(aceStart, 1), 2), 2: daysBefore(today, 15, 2) },
        },
        {
          resident: rafael,
          login: rafaelLogin,
          movedInAt: at(rafaelStart, 2),
          agreedInApp: { 1: at(addDaysUtc(rafaelStart, 1), 4), 2: daysBefore(today, 17, 3) },
        },
      ],
    });

    // Six days ago Rafael deleted his app account, the way Residence Care does
    // it: his login is gone, and his lease, bills, and consents stay.
    const rafaelDeletedAt = daysBefore(today, 6, 5);
    const { before: rafaelAccessBefore } = await deleteResidentLogin(
      tx,
      { userId: rafaelLogin.id, residentId: rafael.id },
      rafaelDeletedAt,
    );
    await tx.auditEvent.create({
      data: {
        organizationId: organization.id,
        action: AuditAction.RESIDENT_APP_ACCOUNT_DELETED,
        actorUserId: rafaelLogin.id,
        actorName: rafaelLogin.name,
        actorEmail: rafaelLogin.email,
        targetType: AuditTargetType.RESIDENT,
        targetId: rafael.id,
        targetLabel: rafaelLogin.name,
        propertyId: property.id,
        before: { status: rafaelAccessBefore },
        after: { status: DELETED_BY_TENANT },
        createdAt: rafaelDeletedAt,
      },
    });

    await seedOpeningAuditEvents(ctx, actor, {
      property,
      maria,
      mariaLease,
      laurenLease,
      unit101: units['101'],
      unit102: units['102'],
      today,
    });
  });

  await seedParkingFloor(organization.id);
  await seedParkingPassAudit(organization.id, actor, today);
  await seedLateFeeDemoForOrg(organization.id);

  console.log(`Opening data seeded for "${ORG_SLUG}".`);
  console.log(`  ${BOARDING_HOUSE} · 8 units on a mapped ground floor, 6 tenancies`);
  console.log('  101 vacant · 102 eight days overdue (chased by text) · 103 paid');
  console.log('  104 due in three days/lease ending · 105 part-paid · 106 due today (Residence Care) · 107 due in nine days');
  console.log('  101/108 vacant · 105 Payment drift · 106 Stable');
  console.log('  Utility billing: 103 electricity not billed (own meter) · 104 water not billed (in the rent)');
  console.log('  Rooms are priced 4,200 to 5,000 a month, and electricity is split off the house bill.');
  console.log('  Destinations (organization fallback): Brickstone Maya (e-wallet), BDO Savings (bank), USDT (TRC20, crypto).');
  console.log('  Rent is paid online to Maya (102, 106, 107), BDO (103), and USDT (105), by check (104), and utilities in cash.');
  console.log('  Staff login: admin@leaseting.com / admin123');
  console.log('  Residence Care: acegabriel0809@gmail.com / pogingace');
  console.log('  Other portal passwords: maria102rent · lauren103rent · ana104rent');
  console.log('  First sign-in: ma.bello@gmail.com / mark105rent (temporary: set a password, then agree to the notice)');
  console.log('  Privacy notice: v1 starter at opening, v2 published 20 days ago by the owner.');
  console.log('  Consent: every tenant attested at move-in. Maria, Ana, and Ace agreed to v2 in the app;');
  console.log('  Lauren agreed to v1 only (asked again on her next open); Mark has not signed in yet.');
  console.log('  App account deleted: 107 Rafael Domingo deleted his six days ago. His lease and bills stay;');
  console.log('  Settings > Users > Tenants > Add tenant login gives him a new one (rafael.domingo@gmail.com).');
  console.log('  Charge catalogue seeded, and every lease carries an itemised rent breakdown.');
  console.log('  Audit log: one opening event per area, dated across the days before today.');
  console.log('  Late fees on: ₱500 after 5 days, posted as Late fee. 102 Maria has one sample bill.');
  console.log(
    '  No floor plan image. Upload the Ground Floor plan in the app: outlines are already mapped',
  );
  console.log('  against it, so the overlay lights up as soon as that plan lands.');
}

interface SeedActor {
  id: string;
  name: string;
  email: string;
}

async function requireSeedOwner(): Promise<SeedActor> {
  const owner = await prisma.user.findUnique({
    where: { email: 'admin@leaseting.com' },
    select: { id: true, name: true, email: true },
  });
  if (!owner) {
    throw new Error('Owner admin@leaseting.com was not seeded. Run the accounts seed first.');
  }
  return owner;
}

/** A Manila morning on a day before the seed's today, stored as UTC. */
function daysBefore(today: Date, days: number, hourUtc = 1): Date {
  return new Date(addDaysUtc(today, -days).getTime() + hourUtc * 60 * 60 * 1000);
}

function isoDay(value: Date): string {
  return value.toISOString().slice(0, 10);
}

function paymentMethodWord(method: PaymentMethod): string {
  if (method === PaymentMethod.CASH) return 'Cash';
  if (method === PaymentMethod.CHECK) return 'Check';
  return 'Online';
}

/**
 * One audit row per area, written only inside the first-create transaction so a
 * second prod seed does not append another set. Parking is the exception: the
 * pass rows are created afterwards by the parking floor, and the log points at
 * one of those instead of inventing a pass.
 */
async function seedOpeningAuditEvents(
  ctx: SeedContext,
  actor: SeedActor,
  house: {
    property: { id: string; name: string; addressLine: string | null; city: string | null };
    maria: { id: string; firstName: string; lastName: string; email: string | null; contactNo: string; notes: string | null };
    mariaLease: { id: string; startDate: Date; endDate: Date };
    laurenLease: { id: string };
    unit101: { id: string };
    unit102: { id: string };
    today: Date;
  },
): Promise<void> {
  const { tx, organizationId } = ctx;
  const { property, maria, mariaLease, laurenLease, today } = house;
  const mariaName = `${maria.firstName} ${maria.lastName}`;

  const attendant = await tx.user.findUnique({
    where: { email: 'marites.parking@leaseting.com' },
    select: {
      name: true,
      email: true,
      members: { where: { organizationId }, select: { id: true }, take: 1 },
    },
  });
  const attendantMember = attendant?.members[0];
  if (!attendant || !attendantMember) {
    throw new Error('Parking attendant Marites Yap has no membership. Cannot seed the team audit event.');
  }

  const rentBill = await tx.bill.findFirst({
    where: { leaseId: mariaLease.id, type: BillType.RENT },
    orderBy: { dueDate: 'asc' },
    select: { id: true, amount: true, dueDate: true, status: true, type: true, chargeName: true },
  });
  if (!rentBill) {
    throw new Error('Maria Santos has no rent bill. Cannot seed the bill audit event.');
  }

  const rentPayment = await tx.payment.findFirst({
    where: { bill: { leaseId: laurenLease.id }, voidedAt: null },
    orderBy: { paidOn: 'desc' },
    select: { id: true, amount: true, method: true, paidOn: true },
  });
  if (!rentPayment) {
    throw new Error('Lauren Tan has no rent payment. Cannot seed the payment audit event.');
  }

  const validId = await tx.residentDocument.create({
    data: {
      organizationId,
      residentId: maria.id,
      fileKey: 'resident-documents/seed-valid-id.pdf',
      fileName: 'maria-santos-valid-id.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 18432,
      label: 'Valid ID',
      createdAt: daysBefore(today, 11),
    },
  });

  // The house fixture moves tenants in through leases, not the wizard. This
  // completed row is that move-in, so the log can point at a real onboarding.
  const moveIn = await tx.residentOnboarding.create({
    data: {
      organizationId,
      status: OnboardingStatus.COMPLETED,
      currentStepKey: 'requirements',
      residentId: maria.id,
      unitId: house.unit102.id,
      leaseId: mariaLease.id,
      createdAt: daysBefore(today, 9),
    },
  });

  const who = { actorUserId: actor.id, actorName: actor.name, actorEmail: actor.email };

  await tx.auditEvent.create({
    data: {
      organizationId,
      action: AuditAction.MEMBER_ROLE_CHANGED,
      ...who,
      targetType: AuditTargetType.MEMBER,
      targetId: attendantMember.id,
      targetLabel: `${attendant.name} <${attendant.email}>`,
      propertyId: null,
      before: { roleName: 'Member' },
      after: { roleName: 'Parking attendant' },
      createdAt: daysBefore(today, 12),
    },
  });

  await tx.auditEvent.create({
    data: {
      organizationId,
      action: AuditAction.RESIDENT_CREATED,
      ...who,
      targetType: AuditTargetType.RESIDENT,
      targetId: maria.id,
      targetLabel: mariaName,
      propertyId: property.id,
      after: {
        name: mariaName,
        email: maria.email,
        phone: maria.contactNo,
        notes: maria.notes,
      },
      createdAt: daysBefore(today, 11, 2),
    },
  });

  await tx.auditEvent.create({
    data: {
      organizationId,
      action: AuditAction.RESIDENT_DOCUMENT_UPLOADED,
      ...who,
      targetType: AuditTargetType.RESIDENT_DOCUMENT,
      targetId: validId.id,
      targetLabel: validId.label,
      propertyId: property.id,
      after: { label: validId.label, fileName: validId.fileName },
      createdAt: daysBefore(today, 10),
    },
  });

  await tx.auditEvent.create({
    data: {
      organizationId,
      action: AuditAction.LEASE_CREATED,
      ...who,
      targetType: AuditTargetType.LEASE,
      targetId: mariaLease.id,
      targetLabel: `${mariaName} · 102`,
      propertyId: property.id,
      after: {
        unit: '102',
        tenant: mariaName,
        startDate: isoDay(mariaLease.startDate),
        endDate: isoDay(mariaLease.endDate),
        rent: UNIT_RENTS['102'].toFixed(2),
        status: 'Active',
      },
      createdAt: daysBefore(today, 9),
    },
  });

  await tx.auditEvent.create({
    data: {
      organizationId,
      action: AuditAction.ONBOARDING_COMPLETED,
      ...who,
      targetType: AuditTargetType.ONBOARDING,
      targetId: moveIn.id,
      targetLabel: `${mariaName} · 102`,
      propertyId: property.id,
      before: { status: 'In progress' },
      after: { status: 'Completed' },
      createdAt: daysBefore(today, 8),
    },
  });

  await tx.auditEvent.create({
    data: {
      organizationId,
      action: AuditAction.BILL_CREATED,
      ...who,
      targetType: AuditTargetType.BILL,
      targetId: rentBill.id,
      targetLabel: `${billLabel(rentBill)} · ${mariaName}`,
      propertyId: property.id,
      after: {
        label: billLabel(rentBill),
        amount: rentBill.amount.toFixed(2),
        dueDate: isoDay(rentBill.dueDate),
        status: rentBill.status === BillStatus.PAID ? 'Paid' : 'Unpaid',
      },
      createdAt: daysBefore(today, 7),
    },
  });

  await tx.auditEvent.create({
    data: {
      organizationId,
      action: AuditAction.PAYMENT_RECORDED,
      ...who,
      targetType: AuditTargetType.PAYMENT,
      targetId: rentPayment.id,
      targetLabel: `${paymentMethodWord(rentPayment.method)} ${rentPayment.amount.toFixed(2)}`,
      propertyId: property.id,
      after: {
        amount: rentPayment.amount.toFixed(2),
        method: paymentMethodWord(rentPayment.method),
        paidOn: isoDay(rentPayment.paidOn),
        status: 'Recorded',
      },
      createdAt: daysBefore(today, 6),
    },
  });

  await tx.auditEvent.create({
    data: {
      organizationId,
      action: AuditAction.PROPERTY_CREATED,
      ...who,
      targetType: AuditTargetType.PROPERTY,
      targetId: property.id,
      targetLabel: property.name,
      propertyId: property.id,
      after: { name: property.name, address: property.addressLine, city: property.city },
      createdAt: daysBefore(today, 5),
    },
  });

  await tx.auditEvent.create({
    data: {
      organizationId,
      action: AuditAction.UNIT_CREATED,
      ...who,
      targetType: AuditTargetType.UNIT,
      targetId: house.unit101.id,
      targetLabel: '101',
      propertyId: property.id,
      after: { unitNo: '101', rent: UNIT_RENTS['101'].toFixed(2) },
      createdAt: daysBefore(today, 4),
    },
  });

  await tx.auditEvent.create({
    data: {
      organizationId,
      action: AuditAction.LATE_FEE_RULE_UPDATED,
      ...who,
      targetType: AuditTargetType.LATE_FEE_RULE,
      targetId: organizationId,
      targetLabel: 'Late fee',
      propertyId: null,
      before: { mode: 'Off', graceDays: LATE_FEE_GRACE_DAYS, fee: 'None' },
      after: { mode: 'On', graceDays: LATE_FEE_GRACE_DAYS, fee: LATE_FEE_AMOUNT.toFixed(2) },
      createdAt: daysBefore(today, 3),
    },
  });
}

/**
 * The parking floor seed creates the passes after the house transaction.
 * Point the log at one of those plates. A second prod seed never reaches here.
 */
async function seedParkingPassAudit(organizationId: string, actor: SeedActor, today: Date): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await useOrganizationContext({ tx, organizationId });
    const pass = await tx.parkingPass.findFirst({
      where: { organizationId, endedAt: null },
      orderBy: { createdAt: 'asc' },
      select: { id: true, plateDisplay: true, propertyId: true },
    });
    if (!pass) {
      console.log('No parking pass was seeded. Skipping the parking audit event.');
      return;
    }
    const compact = pass.plateDisplay.replace(/\s+/g, '');
    await tx.auditEvent.create({
      data: {
        organizationId,
        action: AuditAction.PARKING_PASS_PLATE_CHANGED,
        actorUserId: actor.id,
        actorName: actor.name,
        actorEmail: actor.email,
        targetType: AuditTargetType.PARKING_PASS,
        targetId: pass.id,
        targetLabel: pass.plateDisplay,
        propertyId: pass.propertyId,
        before: { plateDisplay: compact === pass.plateDisplay ? `${pass.plateDisplay} ` : compact },
        after: { plateDisplay: pass.plateDisplay },
        createdAt: daysBefore(today, 2),
      },
    });
  });
}

const LATE_FEE_AMOUNT = new Prisma.Decimal('500.00');
const LATE_FEE_GRACE_DAYS = 5;
const LATE_FEE_DEMO_UNIT = '102';

async function seedLateFeeDemoForOrg(organizationId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const ctx: SeedContext = { tx, organizationId };
    await useOrganizationContext(ctx);
    await ensureDefaultChargeItems(tx, organizationId);
    await seedLateFeeDemo(ctx, dateOnly(new Date()));
  });
  console.log('Late fees: org rule on (₱500 after 5 days as Late fee). 102 has one sample bill.');
}

async function seedLateFeeDemo(ctx: SeedContext, today: Date): Promise<void> {
  const chargeItem = await ctx.tx.chargeItem.findFirst({
    where: { systemKey: ChargeItemSystemKey.LATE_FEE },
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
      dueDate: { lte: addDaysUtc(today, -LATE_FEE_GRACE_DAYS) },
      lateFeeBill: { is: null },
      ...billSourceUnitWhere({ unitNo: LATE_FEE_DEMO_UNIT }),
    },
    orderBy: { dueDate: 'asc' },
    take: 1,
    select: { id: true, residentId: true, leaseId: true, ownershipId: true, dueDate: true },
  });

  const rows = rents.map((rent) => {
    const dueDate = addDaysUtc(rent.dueDate, LATE_FEE_GRACE_DAYS);
    return {
      organizationId: ctx.organizationId,
      ...billSourceOf(rent),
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

async function seedParkingFloor(organizationId: string): Promise<void> {
  await prisma.$transaction(
    async (tx) => {
      await useOrganizationContext({ tx, organizationId });
      await ensureParkingFloor(tx, organizationId);
    },
    { timeout: 180_000, maxWait: 30_000 },
  );
}
