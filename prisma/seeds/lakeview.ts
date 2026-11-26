import { Prisma, PropertyMode } from '@prisma/client';

import { addDaysUtc } from '../../src/modules/bills/billing-period.util';
import { createCredentialUser } from '../../src/core/auth/provisioning';
import { prisma } from '../../src/core/database/prisma.client';
import { resolveLeaseUtilityBilling } from '../../src/modules/leases/lease-utility-billing.util';
import {
  type SeedContext,
  billMonths,
  billingPeriodsThrough,
  dateOnly,
  ensurePropertyType,
  monthsBefore,
  periodOf,
  readAsOrganization,
  rentStatesEndingWith,
  singleRentCharge,
  useOrganizationContext,
  yearsAfter,
} from './support';

/**
 * A second, smaller property for Kit's tenant mentions:
 * - a second Maria Santos, so two tenants share a name in different units;
 * - Joy Mendoza, a tenant the property-limited staff member below cannot reach;
 * - Paolo Cruz, staff limited to the boarding house.
 */
export const LAKEVIEW = 'Lakeview Residences';

const MONTHS_SINCE_OPENING = 4;

const LIMITED_STAFF = { name: 'Paolo Cruz', email: 'paolo.cruz@leaseting.com' } as const;
const LIMITED_STAFF_PASSWORD = process.env.SEED_PASSWORD || 'staff123';

const UNITS = { A1: 6000, A2: 5200 } as const;
type LakeviewUnit = keyof typeof UNITS;

const RENT_DUE_OFFSET_DAYS = { mariaOverdue: -20, joyDueSoon: 6 } as const;

interface LakeviewTenant {
  firstName: string;
  lastName: string;
  contactNo: string;
  notes: string;
  unitNo: LakeviewUnit;
  dueDate: Date;
  /** How the latest month stands. Every month before it was paid on its due date. */
  latestUnpaid: boolean;
}

export async function seedLakeviewDemo(organizationSlug: string, boardingHouse: string): Promise<void> {
  const organization = await prisma.organization.findUnique({ where: { slug: organizationSlug } });
  if (!organization) {
    throw new Error(`Organization "${organizationSlug}" not found. Run prisma/seeds/index.ts first.`);
  }

  const brickstone = await readAsOrganization(organization.id, (tx) =>
    tx.property.findFirst({ where: { organizationId: organization.id, name: boardingHouse }, select: { id: true } }),
  );
  if (!brickstone) throw new Error(`"${boardingHouse}" not found. Seed the boarding house first.`);

  await seedLimitedStaff(organization.id, brickstone.id);

  const existing = await readAsOrganization(organization.id, (tx) =>
    tx.property.findFirst({ where: { organizationId: organization.id, name: LAKEVIEW }, select: { id: true } }),
  );
  if (existing) {
    console.log(`"${LAKEVIEW}" is already seeded for "${organizationSlug}". Skipping it.`);
    return;
  }

  const today = dateOnly(new Date());
  const opened = periodOf(monthsBefore(today, MONTHS_SINCE_OPENING));
  const tenants: LakeviewTenant[] = [
    {
      firstName: 'Maria',
      lastName: 'Santos',
      contactNo: '09175550142',
      notes: 'Shares her name with the Brickstone 102 tenant. Mention her with @ to be sure.',
      unitNo: 'A1',
      dueDate: addDaysUtc(today, RENT_DUE_OFFSET_DAYS.mariaOverdue),
      latestUnpaid: true,
    },
    {
      firstName: 'Joy',
      lastName: 'Mendoza',
      contactNo: '09285550178',
      notes: 'Pays in cash at the office.',
      unitNo: 'A2',
      dueDate: addDaysUtc(today, RENT_DUE_OFFSET_DAYS.joyDueSoon),
      latestUnpaid: true,
    },
  ];

  await prisma.$transaction(async (tx) => {
    const ctx: SeedContext = { tx, organizationId: organization.id };
    await useOrganizationContext(ctx);

    const property = await tx.property.create({
      data: {
        organizationId: organization.id,
        name: LAKEVIEW,
        propertyTypeId: await ensurePropertyType(tx, organization.id, 'Apartment', opened),
        addressLine: '18 Lakeview Drive',
        city: 'Taguig',
        mode: PropertyMode.RENTAL,
        createdAt: opened,
      },
    });
    const floor = await tx.floor.create({
      data: { organizationId: organization.id, propertyId: property.id, level: 1, name: 'Ground Floor', createdAt: opened },
    });

    for (const tenant of tenants) {
      const unit = await tx.unit.create({
        data: {
          organizationId: organization.id,
          propertyId: property.id,
          floorId: floor.id,
          unitNo: tenant.unitNo,
          monthlyRent: UNITS[tenant.unitNo],
          createdAt: opened,
        },
      });
      const resident = await tx.resident.create({
        data: {
          organizationId: organization.id,
          firstName: tenant.firstName,
          lastName: tenant.lastName,
          contactNo: tenant.contactNo,
          notes: tenant.notes,
          createdAt: opened,
        },
      });
      const lease = await tx.lease.create({
        data: {
          organizationId: organization.id,
          unitId: unit.id,
          residentId: resident.id,
          startDate: opened,
          endDate: yearsAfter(opened, 1),
          dueDay: tenant.dueDate.getUTCDate(),
          monthlyRent: new Prisma.Decimal(UNITS[tenant.unitNo]),
          rentCharges: singleRentCharge(UNITS[tenant.unitNo]),
          ...resolveLeaseUtilityBilling(property),
          createdAt: opened,
        },
      });
      const periods = billingPeriodsThrough(opened, tenant.dueDate);
      await billMonths(
        ctx,
        lease,
        UNITS[tenant.unitNo],
        periods,
        today,
        rentStatesEndingWith(periods, [], tenant.latestUnpaid ? 'unpaid' : 'auto'),
      );
    }
  });

  console.log(`Kit mention fixtures seeded: ${LAKEVIEW}, Taguig.`);
  console.log('  A1 Maria Santos (20 days overdue) shares her name with Brickstone 102 Maria Santos.');
  console.log('  A2 Joy Mendoza (due in six days) is outside the limited staff member\'s property.');
  console.log(`  Limited staff: ${LIMITED_STAFF.email} / ${LIMITED_STAFF_PASSWORD} (${boardingHouse} only)`);
}

/** A member who works only at the boarding house, so Lakeview is out of their reach. */
async function seedLimitedStaff(organizationId: string, propertyId: string): Promise<void> {
  const existing = await prisma.user.findUnique({ where: { email: LIMITED_STAFF.email } });
  if (existing) {
    console.log(`Limited staff member already exists: ${existing.email}. Skipping.`);
    return;
  }

  await prisma.$transaction(async (tx) => {
    const user = await createCredentialUser(tx, {
      name: LIMITED_STAFF.name,
      email: LIMITED_STAFF.email,
      password: LIMITED_STAFF_PASSWORD,
    });
    await tx.member.create({
      data: { organizationId, userId: user.id, role: 'member', propertyIds: [propertyId] },
    });
  });
}
