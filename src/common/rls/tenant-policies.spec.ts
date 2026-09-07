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
    'rate_plan_duration_tiers',
    'rate_plan_duration_tier_amounts',
    'rate_plan_overtime_amounts',
    'parking_rules',
    'parking_terminals',
    'parking_shifts',
    'parking_sessions',
  ])(
    'covers %s with FORCE ROW LEVEL SECURITY',
    (table) => {
      expect(sql).toContain(`ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY`);
      expect(sql).toContain(`ALTER TABLE "${table}" FORCE ROW LEVEL SECURITY`);
      expect(sql).toContain(`CREATE POLICY "tenant_isolation" ON "${table}"`);
    },
  );

  it('enforces one open shift per terminal at the database', () => {
    expect(sql).toContain('parking_shifts_one_open_per_terminal');
    expect(sql).toContain("WHERE \"status\" = 'OPEN'");
  });

  it('enforces one pending submission per bill at the database', () => {
    expect(sql).toContain('payment_submissions_one_pending_per_bill');
    expect(sql).toContain("WHERE \"status\" = 'PENDING_REVIEW'");
  });
});
