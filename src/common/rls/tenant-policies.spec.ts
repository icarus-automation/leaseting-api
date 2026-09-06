import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('tenant RLS policies', () => {
  const sql = readFileSync(join(__dirname, '../../../prisma/rls/tenant-policies.sql'), 'utf8');

  it.each([
    'tenant_accounts',
    'payment_destinations',
    'payment_submissions',
    'vehicle_types',
    'rate_plans',
    'rate_plan_amounts',
    'parking_rules',
    'parking_terminals',
  ])(
    'covers %s with FORCE ROW LEVEL SECURITY',
    (table) => {
      expect(sql).toContain(`ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY`);
      expect(sql).toContain(`ALTER TABLE "${table}" FORCE ROW LEVEL SECURITY`);
      expect(sql).toContain(`CREATE POLICY "tenant_isolation" ON "${table}"`);
    },
  );

  it('enforces one pending submission per bill at the database', () => {
    expect(sql).toContain('payment_submissions_one_pending_per_bill');
    expect(sql).toContain("WHERE \"status\" = 'PENDING_REVIEW'");
  });
});
