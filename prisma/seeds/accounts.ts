import { hashPassword } from 'better-auth/crypto';

import { PARKING_ATTENDANT_ROLE } from '../../src/core/auth/organization-roles';
import { CREDENTIAL_PROVIDER_ID, createCredentialUser } from '../../src/core/auth/provisioning';
import { prisma } from '../../src/core/database/prisma.client';
import { ensureDefaultChargeItems } from '../../src/modules/charge-items/charge-item.defaults';
import { ensurePrivacyNotice } from '../../src/modules/privacy/privacy-notice.starter';

const SUPER_ADMIN_NAME = 'Super Admin';
const SUPER_ADMIN_EMAIL = 'admin@icarusautomation.com';

const ORG_NAME = 'Icarus.Automation';
const ORG_SLUG = 'icarus-automation';
const OWNER_NAME = 'Leaseting Admin';
const OWNER_EMAIL = 'admin@leaseting.com';

const PARKING_ATTENDANTS = [
  { displayName: 'Ana Reyes', email: 'parkingattendant@leaseting.com' },
  { displayName: 'Marites Yap', email: 'marites.parking@leaseting.com' },
] as const;

const LEGACY_ATTENDANT_DISPLAY_NAME = 'Parking Attendant';

const SUPER_ADMIN_PASSWORD = process.env.SEED_PASSWORD || 'admin123';
const OWNER_PASSWORD = process.env.SEED_PASSWORD || 'admin123';

const PARKING_ATTENDANT_PASSWORD = process.env.SEED_PARKING_PASSWORD || 'parking123';

const BRICKSTONE_SUPERVISOR = {
  name: 'Parking Supervisor',
  email: 'parkingsupervisor@leaseting.com',
  password: 'parkingsupervisor123',
};
const LEGACY_BRICKSTONE_STAFF_EMAIL = 'paolo.cruz@leaseting.com';

async function seedSuperAdmin(): Promise<void> {
  const email = SUPER_ADMIN_EMAIL.trim().toLowerCase();

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    console.log(`Seed user already exists: ${existing.email} (id=${existing.id}). Skipping.`);
    return;
  }

  const user = await prisma.$transaction((tx) =>
    createCredentialUser(tx, { name: SUPER_ADMIN_NAME, email, password: SUPER_ADMIN_PASSWORD }, 'admin'),
  );

  console.log(`Seed super admin created: ${user.email} (id=${user.id})`);
  console.log(`Password: ${SUPER_ADMIN_PASSWORD} — change it after first login.`);
}

async function seedOrganization(): Promise<void> {
  const existing = await prisma.organization.findUnique({ where: { slug: ORG_SLUG } });
  if (existing) {
    console.log(`Organization already exists: ${existing.slug} (id=${existing.id}). Skipping.`);
    return;
  }

  await prisma.$transaction(async (tx) => {
    const organization = await tx.organization.create({
      data: { name: ORG_NAME, slug: ORG_SLUG, contactEmail: OWNER_EMAIL },
    });
    const owner = await createCredentialUser(tx, {
      name: OWNER_NAME,
      email: OWNER_EMAIL,
      password: OWNER_PASSWORD,
    });
    await tx.member.create({
      data: { organizationId: organization.id, userId: owner.id, role: 'owner' },
    });
  });

  console.log(`Organization created: ${ORG_SLUG}`);
  console.log(`Owner login: ${OWNER_EMAIL} / ${OWNER_PASSWORD}`);
}

async function seedParkingAttendant(
  organizationId: string,
  attendant: { displayName: string; email: string },
): Promise<void> {
  const email = attendant.email.trim().toLowerCase();

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing?.name === LEGACY_ATTENDANT_DISPLAY_NAME) {
    const updated = await prisma.user.update({
      where: { id: existing.id },
      data: { name: attendant.displayName },
    });
    console.log(`Parking attendant display name updated: ${updated.name} (${updated.email}).`);
    return;
  }
  if (existing) {
    console.log(`Parking attendant already exists: ${existing.email} (id=${existing.id}). Skipping.`);
    return;
  }

  await prisma.$transaction(async (tx) => {
    const user = await createCredentialUser(tx, {
      name: attendant.displayName,
      email,
      password: PARKING_ATTENDANT_PASSWORD,
    });
    await tx.member.create({
      data: { organizationId, userId: user.id, role: PARKING_ATTENDANT_ROLE },
    });
  });

  console.log(`Parking terminal login: ${email} / ${PARKING_ATTENDANT_PASSWORD}`);
}

export async function seedBrickstoneStaff(organizationId: string, propertyId: string): Promise<void> {
  const { email, name, password } = BRICKSTONE_SUPERVISOR;

  const outcome = await prisma.$transaction(async (tx) => {
    const [existing, conflictingUser] = await tx.user.findMany({
      where: { email: { in: [LEGACY_BRICKSTONE_STAFF_EMAIL, email] } },
      select: {
        id: true,
        email: true,
        members: { where: { organizationId }, select: { id: true } },
      },
    });
    if (conflictingUser) throw new Error('Both Brickstone staff emails are already in use.');

    if (existing) {
      if (!existing.members.length) throw new Error(`${existing.email} is not a member of the seed organization.`);
      if (existing.email === email) return;

      await tx.user.update({ where: { id: existing.id, email: existing.email }, data: { name, email } });
      const { count } = await tx.account.updateMany({
        where: { userId: existing.id, providerId: CREDENTIAL_PROVIDER_ID },
        data: { password: await hashPassword(password) },
      });
      if (count !== 1) throw new Error(`Expected one credential account for ${existing.email}, found ${count}.`);
      return 'updated';
    }

    const user = await createCredentialUser(tx, BRICKSTONE_SUPERVISOR);
    await tx.member.create({
      data: { organizationId, userId: user.id, role: 'member', propertyIds: [propertyId] },
    });
    return 'created';
  });
  if (outcome) console.log(`Brickstone-only staff login ${outcome}: ${email}`);
}

/** `privacyNoticeSince` dates the starter notice when it is first published. */
export async function seedBaseAccounts(options: { privacyNoticeSince?: Date } = {}): Promise<void> {
  await seedSuperAdmin();
  await seedOrganization();

  const organization = await prisma.organization.findUnique({ where: { slug: ORG_SLUG } });
  if (!organization) {
    throw new Error(`Organization "${ORG_SLUG}" not found. Cannot seed its staff.`);
  }

  for (const attendant of PARKING_ATTENDANTS) {
    await seedParkingAttendant(organization.id, attendant);
  }

  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org_id', ${organization.id}, true)`;
    await ensureDefaultChargeItems(tx, organization.id);
    // Version 1 is the starter notice, as for any new organization.
    await ensurePrivacyNotice(tx, organization, { publishedAt: options.privacyNoticeSince });
  });
}
