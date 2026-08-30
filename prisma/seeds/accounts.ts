import { createCredentialUser } from '../../src/core/auth/provisioning';
import { prisma } from '../../src/core/database/prisma.client';

/**
 * The two staff accounts every environment starts with: a platform super admin
 * and the Icarus.Automation organization with its owner.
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
 * Staff accounts take SEED_PASSWORD when it is set — that is how production
 * gets seeded without the throwaway local defaults ever reaching a real server.
 * Change it through the running app after first login either way.
 */
const SUPER_ADMIN_PASSWORD = process.env.SEED_PASSWORD || 'admin123';
const OWNER_PASSWORD = process.env.SEED_PASSWORD || 'admin123';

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

export async function seedBaseAccounts(): Promise<void> {
  await seedSuperAdmin();
  await seedOrganization();
}
