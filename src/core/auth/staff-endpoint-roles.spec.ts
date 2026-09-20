import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { PARKING_ATTENDANT_ROLE, TENANT_ROLE, audienceOf } from './organization-roles';

function controllerFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) controllerFiles(full, acc);
    else if (entry.endsWith('.controller.ts')) acc.push(full);
  }
  return acc;
}

const DEDICATED_APP_ROLES = [TENANT_ROLE, PARKING_ATTENDANT_ROLE];

describe('staff and dedicated app authorization matrix', () => {
  it('gives every dedicated app role a non-staff audience', () => {
    for (const role of DEDICATED_APP_ROLES) expect(audienceOf(role)).not.toBe('staff');
    for (const role of ['owner', 'admin', 'member']) expect(audienceOf(role)).toBe('staff');
  });

  it('gives the dedicated app roles no organization permissions', () => {
    const source = readFileSync(join(__dirname, 'organization-access.ts'), 'utf8');
    expect(source).toMatch(/const noStaffPermissions[\s\S]*?organization:\s*\[\][\s\S]*?member:\s*\[\][\s\S]*?invitation:\s*\[\]/);
    expect(source).toMatch(/export const tenantRole = organizationAc\.newRole\(\{ \.\.\.noStaffPermissions \}\)/);
    expect(source).toMatch(
      /export const parkingAttendantRole = organizationAc\.newRole\(\{ \.\.\.noStaffPermissions \}\)/,
    );
  });

  it('does not grant a dedicated app role OrgRoles on staff controllers', () => {
    const files = controllerFiles(join(__dirname, '../../modules'));
    for (const file of files) {
      if (file.replaceAll('\\', '/').endsWith('portal/portal.controller.ts')) continue;
      const source = readFileSync(file, 'utf8');
      for (const role of DEDICATED_APP_ROLES) {
        expect(source).not.toMatch(new RegExp(`@OrgRoles\\(\\[[^\\]]*['"]${role}['"]`));
      }
    }
  });

  it('lets portal session service reject staff instead of a tenant OrgRoles grant', () => {
    const source = readFileSync(join(__dirname, '../../modules/portal/portal.controller.ts'), 'utf8');
    expect(source).toMatch(/@AllowAudience\('tenant'\)/);
    expect(source).not.toMatch(/@OrgRoles/);
  });

  it('lets parking catalog bootstrap opt in the parking audience instead of an OrgRoles grant', () => {
    const source = readFileSync(
      join(__dirname, '../../modules/parking-catalog/parking-catalog.controller.ts'),
      'utf8',
    );
    expect(source).toMatch(/@AllowAudience\('parking'\)/);
    expect(source).not.toMatch(/@OrgRoles/);
  });

  it('keeps parking in and parking out off the staff controller', () => {
    const source = readFileSync(
      join(__dirname, '../../modules/parking-overview/parking-overview.controller.ts'),
      'utf8',
    );
    expect(source).not.toMatch(/@Post\('sessions'\)/);
    expect(source).not.toMatch(/exit|fee-preview|declare/);
  });

  it('restricts organization updates to owner and admin', () => {
    const source = readFileSync(
      join(__dirname, '../../modules/organization/organization.controller.ts'),
      'utf8',
    );
    expect(source).toMatch(/@OrgRoles\(\['owner', 'admin'\]\)\s*\r?\n\s*async updateOrganization/);
  });

  it('restricts parking voids and shift confirmations to owner and admin', () => {
    const source = readFileSync(
      join(__dirname, '../../modules/parking-overview/parking-overview.controller.ts'),
      'utf8',
    );
    expect(source).toMatch(/@OrgRoles\(\['owner', 'admin'\]\)\s*\r?\n\s*async voidSession/);
    expect(source).toMatch(/@OrgRoles\(\['owner', 'admin'\]\)\s*\r?\n\s*async confirmShift/);
  });

  it('restricts submission approval and rejection to owner and admin', () => {
    const source = readFileSync(
      join(__dirname, '../../modules/payment-submissions/payment-submissions.controller.ts'),
      'utf8',
    );
    expect(source).toMatch(/@OrgRoles\(\['owner', 'admin'\]\)\s*\r?\n\s*async approveSubmission/);
    expect(source).toMatch(/@OrgRoles\(\['owner', 'admin'\]\)\s*\r?\n\s*async rejectSubmission/);
  });

  it('default-denies dedicated app sessions from sampled staff endpoints', () => {
    const samples = [
      '../../modules/bills/bills.controller.ts',
      '../../modules/bills/payments.controller.ts',
      '../../modules/tenants/tenants.controller.ts',
      '../../modules/leases/leases.controller.ts',
      '../../modules/reports/reports.controller.ts',
      '../../modules/kit/events/kit-events.controller.ts',
      '../../modules/payment-destinations/payment-destinations.controller.ts',
      '../../modules/tenants/tenant-accounts.controller.ts',
      '../../modules/payment-submissions/payment-submissions.controller.ts',
      '../../modules/parking-overview/parking-overview.controller.ts',
      '../../modules/maintenance-requests/maintenance-requests.controller.ts',
      '../../modules/organization/organization.controller.ts',
    ];
    for (const relative of samples) {
      const source = readFileSync(join(__dirname, relative), 'utf8');
      expect(source).toMatch(/@OrgRoles\(\['owner', 'admin', 'member'\]\)/);
      expect(source).not.toMatch(/AllowAudience/);
    }
  });

  it('keeps filing a maintenance request on Residence Care, off the staff controller', () => {
    const staff = readFileSync(
      join(__dirname, '../../modules/maintenance-requests/maintenance-requests.controller.ts'),
      'utf8',
    );
    expect(staff).not.toMatch(/@Post\(\)/);
    expect(staff).toMatch(/@Post\(':id\/start'\)/);
    expect(staff).toMatch(/@Post\(':id\/resolve'\)/);

    const portal = readFileSync(join(__dirname, '../../modules/portal/portal.controller.ts'), 'utf8');
    expect(portal).toMatch(/@Post\('maintenance-requests'\)/);
    expect(portal).not.toMatch(/maintenance-requests\/:id\/(start|resolve)/);
  });
});
