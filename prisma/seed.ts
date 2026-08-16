import 'dotenv/config';

import { createCredentialUser } from '../src/core/auth/provisioning';
import { prisma } from '../src/core/database/prisma.client';

// Default bootstrap super admin for local development. Change the password via the
// running app (or delete the row and re-seed) immediately after first login.
// Do NOT deploy with these defaults in place.
const SEED_NAME = 'Super Admin';
const SEED_EMAIL = 'admin@icarusautomation.com';
const SEED_PASSWORD = 'admin123';

// Demo tenant organization. Local dev only. Fresh state: org + owner only,
// no properties/units/tenants/leases/bills — add those through the running app.
const DEMO_ORG_NAME = 'Icarus.Automation';
const DEMO_ORG_SLUG = 'icarus-automation';
const DEMO_OWNER_NAME = 'Ace Gabriel P. Pasiliao';
const DEMO_OWNER_EMAIL = 'acegabriel0809@gmail.com';
const DEMO_OWNER_PASSWORD = 'pogingace';

async function seedSuperAdmin() {
  const email = SEED_EMAIL.trim().toLowerCase();

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    console.log(`Seed user already exists: ${existing.email} (id=${existing.id}). Skipping.`);
    return;
  }

  const user = await prisma.$transaction((tx) =>
    createCredentialUser(tx, { name: SEED_NAME, email, password: SEED_PASSWORD }, 'admin'),
  );

  console.log(`Seed super admin created: ${user.email} (id=${user.id})`);
  console.log(`Default password: ${SEED_PASSWORD} — change it after first login.`);
}

async function seedDemoOrganization() {
  const existing = await prisma.organization.findUnique({ where: { slug: DEMO_ORG_SLUG } });
  if (existing) {
    console.log(`Demo organization already exists: ${existing.slug} (id=${existing.id}). Skipping.`);
    return;
  }

  await prisma.$transaction(async (tx) => {
    const organization = await tx.organization.create({
      data: { name: DEMO_ORG_NAME, slug: DEMO_ORG_SLUG },
    });
    const owner = await createCredentialUser(tx, {
      name: DEMO_OWNER_NAME,
      email: DEMO_OWNER_EMAIL,
      password: DEMO_OWNER_PASSWORD,
    });
    await tx.member.create({
      data: { organizationId: organization.id, userId: owner.id, role: 'owner' },
    });
  });

  console.log(`Demo organization created: ${DEMO_ORG_SLUG}`);
  console.log(`Demo owner login: ${DEMO_OWNER_EMAIL} / ${DEMO_OWNER_PASSWORD}`);
}

async function main() {
  await seedSuperAdmin();
  await seedDemoOrganization();
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
