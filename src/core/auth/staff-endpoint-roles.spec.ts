import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

function controllerFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) controllerFiles(full, acc);
    else if (entry.endsWith('.controller.ts')) acc.push(full);
  }
  return acc;
}

describe('staff and tenant authorization matrix', () => {
  it('gives the tenant organization role no staff permissions', () => {
    const source = readFileSync(join(__dirname, 'organization-access.ts'), 'utf8');
    expect(source).toMatch(/export const tenantRole[\s\S]*organization:\s*\[\]/);
    expect(source).toMatch(/member:\s*\[\]/);
    expect(source).toMatch(/invitation:\s*\[\]/);
  });

  it('does not grant tenant OrgRoles on staff controllers', () => {
    const files = controllerFiles(join(__dirname, '../../modules'));
    for (const file of files) {
      if (file.replaceAll('\\', '/').endsWith('portal/portal.controller.ts')) continue;
      const source = readFileSync(file, 'utf8');
      expect(source).not.toMatch(/@OrgRoles\(\[[^\]]*['"]tenant['"]/);
    }
  });

  it('lets portal session service reject staff instead of a tenant OrgRoles grant', () => {
    const source = readFileSync(join(__dirname, '../../modules/portal/portal.controller.ts'), 'utf8');
    expect(source).toMatch(/@AllowTenantAccess\(\)/);
    expect(source).not.toMatch(/@OrgRoles/);
  });

  it('restricts submission approval and rejection to owner and admin', () => {
    const source = readFileSync(
      join(__dirname, '../../modules/payment-submissions/payment-submissions.controller.ts'),
      'utf8',
    );
    expect(source).toMatch(/@OrgRoles\(\['owner', 'admin'\]\)\s*\r?\n\s*async approveSubmission/);
    expect(source).toMatch(/@OrgRoles\(\['owner', 'admin'\]\)\s*\r?\n\s*async rejectSubmission/);
  });

  it('default-denies tenant from sampled staff endpoints', () => {
    const samples = [
      '../../modules/bills/bills.controller.ts',
      '../../modules/bills/payments.controller.ts',
      '../../modules/tenants/tenants.controller.ts',
      '../../modules/leases/leases.controller.ts',
      '../../modules/reports/reports.controller.ts',
      '../../modules/kit/kit.controller.ts',
      '../../modules/payment-destinations/payment-destinations.controller.ts',
      '../../modules/tenants/tenant-accounts.controller.ts',
      '../../modules/payment-submissions/payment-submissions.controller.ts',
    ];
    for (const relative of samples) {
      const source = readFileSync(join(__dirname, relative), 'utf8');
      expect(source).toMatch(/@OrgRoles\(\['owner', 'admin', 'member'\]\)/);
      expect(source).not.toMatch(/AllowTenantAccess/);
    }
  });
});
