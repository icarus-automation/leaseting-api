import { normalizePersonName } from '../../src/common/utils/person-name.util';
import { prisma } from '../../src/core/database/prisma.client';
import { useOrganizationContext } from './support';

/**
 * Stores every person's name the way the API saves it now: logins, tenants, and parking
 * pass holders. Only names that change are written, and no row is added or removed, so
 * running it again does nothing.
 */
export async function normalizeStoredNames(): Promise<void> {
  let changed = 0;

  const users = await prisma.user.findMany({ select: { id: true, name: true } });
  for (const user of users) {
    const name = normalizePersonName(user.name);
    if (name === user.name) continue;
    await prisma.user.update({ where: { id: user.id }, data: { name } });
    changed += 1;
  }

  const organizations = await prisma.organization.findMany({ select: { id: true } });
  for (const { id: organizationId } of organizations) {
    changed += await prisma.$transaction(async (tx) => {
      await useOrganizationContext({ tx, organizationId });
      let count = 0;

      const residents = await tx.resident.findMany({ select: { id: true, firstName: true, lastName: true } });
      for (const resident of residents) {
        const firstName = normalizePersonName(resident.firstName);
        const lastName = normalizePersonName(resident.lastName);
        if (firstName === resident.firstName && lastName === resident.lastName) continue;
        await tx.resident.update({ where: { id: resident.id }, data: { firstName, lastName } });
        count += 1;
      }

      const passes = await tx.parkingPass.findMany({ select: { id: true, holderName: true } });
      for (const pass of passes) {
        const holderName = normalizePersonName(pass.holderName);
        if (holderName === pass.holderName) continue;
        await tx.parkingPass.update({ where: { id: pass.id }, data: { holderName } });
        count += 1;
      }

      return count;
    });
  }

  console.log(changed === 0 ? 'Every stored name is already normalized.' : `Normalized ${changed} stored ${changed === 1 ? 'name' : 'names'}.`);
}
