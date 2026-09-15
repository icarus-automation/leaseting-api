import { PARKING_ATTENDANT_ROLE } from '../../src/core/auth/organization-roles';
import { createCredentialUser } from '../../src/core/auth/provisioning';
import { prisma } from '../../src/core/database/prisma.client';
import { ensureDefaultChargeItems } from '../../src/modules/charge-items/charge-item.defaults';

/**
 * The accounts every environment starts with: a platform super admin, the
 * Icarus.Automation organization with its owner, and the parking terminal
 * attendant that signs in on the H10S handheld.
 *
 * Identity tables only — no RLS involved — and idempotent, so it is safe to
 * re-run after a redeploy. Shared by prisma/seeds/index.ts (local) and
 * prisma/seeds/prod.ts (production). Residence Care tenant logins are created
 * with the portfolio in prisma/seeds/prod-data.ts.
 */
const SUPER_ADMIN_NAME = 'Super Admin';
const SUPER_ADMIN_EMAIL = 'admin@icarusautomation.com';

const ORG_NAME = 'Icarus.Automation';
const ORG_SLUG = 'icarus-automation';
const OWNER_NAME = 'Leaseting Admin';
const OWNER_EMAIL = 'admin@leaseting.com';

/**
 * The gate roster.
 *
 * Three attendants rather than one because a single guard makes every
 * per-attendant figure on the parking reports a one-row chart, which cannot be
 * wrong and therefore cannot be checked. The first entry keeps the original
 * terminal email, so existing device configuration still works when its
 * display name is corrected.
 */
const PARKING_ATTENDANTS = [
  { displayName: 'Ana Reyes', email: 'parkingattendant@leaseting.com' },
  { displayName: 'Rico Delgado', email: 'rico.parking@leaseting.com' },
  { displayName: 'Marites Yap', email: 'marites.parking@leaseting.com' },
] as const;

const LEGACY_ATTENDANT_DISPLAY_NAME = 'Parking Attendant';

/**
 * A staff admin who is not the owner. Voids and shift confirmations are
 * attributed to a person, and an audit trail with exactly one name in it never
 * shows whether the column works.
 */
const OPS_ADMIN_NAME = 'Ops Manager';
const OPS_ADMIN_EMAIL = 'ops@leaseting.com';

/**
 * Staff accounts take SEED_PASSWORD when it is set — that is how production
 * gets seeded without the throwaway local defaults ever reaching a real server.
 * Change it through the running app after first login either way.
 */
const SUPER_ADMIN_PASSWORD = process.env.SEED_PASSWORD || 'admin123';
const OWNER_PASSWORD = process.env.SEED_PASSWORD || 'admin123';

/**
 * The terminal login has its own variable. It is not a staff account, and the
 * handheld is set up by whoever installs it — the person doing that has to be
 * told the password, which is exactly what SEED_PASSWORD is meant to avoid
 * happening to the admin accounts.
 */
const PARKING_ATTENDANT_PASSWORD = process.env.SEED_PARKING_PASSWORD || 'parking123';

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
      data: { name: ORG_NAME, slug: ORG_SLUG },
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

/**
 * One member of the gate roster. Separate from seedOrganization so that an
 * environment seeded before a given guard existed still gets the account on the
 * next deploy, instead of being skipped along with the organization.
 *
 * `parking_attendant` carries no staff permissions: AudienceGuard turns it away
 * from every staff endpoint and leaseting-client refuses the session at login.
 */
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

/**
 * A staff admin alongside the owner. Takes the same password variable as the
 * owner, because it is a staff account and is meant to be rotated with them.
 */
async function seedOpsAdmin(organizationId: string): Promise<void> {
  const email = OPS_ADMIN_EMAIL.trim().toLowerCase();

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    console.log(`Ops admin already exists: ${existing.email} (id=${existing.id}). Skipping.`);
    return;
  }

  await prisma.$transaction(async (tx) => {
    const user = await createCredentialUser(tx, {
      name: OPS_ADMIN_NAME,
      email,
      password: OWNER_PASSWORD,
    });
    await tx.member.create({ data: { organizationId, userId: user.id, role: 'admin' } });
  });

  console.log(`Ops admin login: ${email} / ${OWNER_PASSWORD}`);
}

export async function seedBaseAccounts(): Promise<void> {
  await seedSuperAdmin();
  await seedOrganization();

  const organization = await prisma.organization.findUnique({ where: { slug: ORG_SLUG } });
  if (!organization) {
    throw new Error(`Organization "${ORG_SLUG}" not found. Cannot seed its staff.`);
  }

  await seedOpsAdmin(organization.id);
  for (const attendant of PARKING_ATTENDANTS) {
    await seedParkingAttendant(organization.id, attendant);
  }

  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org_id', ${organization.id}, true)`;
    await ensureDefaultChargeItems(tx, organization.id);
  });
}
