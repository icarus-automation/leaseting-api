import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('tenant RLS policies', () => {
  const sql = readFileSync(join(__dirname, '../../../prisma/rls/tenant-policies.sql'), 'utf8');

  it.each([
    'resident_accounts',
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
    'late_fee_rules',
    'maintenance_requests',
    'audit_events',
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

  it('refuses an enabled late-fee rule that is missing a charge item or matching amount', () => {
    expect(sql).toContain('late_fee_rules_enabled_is_complete');
    expect(sql).toContain('NOT "is_enabled" OR');
    expect(sql).toContain('"charge_item_id" IS NOT NULL');
  });

  it('keeps the audit log append-only at the database', () => {
    expect(sql).toContain('CREATE TRIGGER "audit_events_append_only"');
    expect(sql).toContain('BEFORE UPDATE OR DELETE ON "audit_events"');
    expect(sql).toContain('BEFORE TRUNCATE ON "audit_events"');
    expect(sql).toContain("RAISE EXCEPTION 'audit_events is append-only: % is not allowed', TG_OP");
  });

  it('refuses a maintenance request whose status skips a step or carries more than three photos', () => {
    expect(sql).toContain('maintenance_requests_status_is_consistent');
    expect(sql).toContain(`("status" = 'RESOLVED' AND "started_at" IS NOT NULL AND "resolved_at" IS NOT NULL)`);
    expect(sql).toContain('maintenance_requests_at_most_three_photos');
    expect(sql).toContain('cardinality("photo_keys") <= 3');
  });
});
