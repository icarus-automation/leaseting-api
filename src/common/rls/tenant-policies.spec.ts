import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const PRISMA_DIR = join(__dirname, '../../../prisma');

/** The text of every migration, in the order Prisma applies them. A folder without a migration.sql is Prisma's to report. */
function migrationsSql(): string[] {
  const dir = join(PRISMA_DIR, 'migrations');
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(dir, entry.name, 'migration.sql')))
    .map((entry) => entry.name)
    .sort()
    .map((name) => readFileSync(join(dir, name, 'migration.sql'), 'utf8'));
}

/** The lines of `sql` from the one starting with `first` through the one starting with `last`. */
function block(sql: string, first: string, last: string): string {
  const lines = sql.split(/\r?\n/);
  const start = lines.findIndex((line) => line.startsWith(first));
  const end = lines.findIndex((line, index) => index >= start && line.startsWith(last));
  if (start === -1 || end === -1) throw new Error(`No block from "${first}" to "${last}"`);
  return lines.slice(start, end + 1).join('\n');
}

describe('tenant RLS policies', () => {
  const sql = readFileSync(join(PRISMA_DIR, 'rls/tenant-policies.sql'), 'utf8');

  it.each([
    'acknowledgement_counters',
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
    'parking_pass_settings',
    'parking_pass_prices',
    'parking_passes',
    'parking_pass_payments',
    'parking_pass_refunds',
    'late_fee_rules',
    'maintenance_requests',
    'maintenance_request_rounds',
    'maintenance_request_comments',
    'announcements',
    'announcement_units',
    'unit_ownerships',
    'audit_events',
    'privacy_notice_versions',
    'privacy_consents',
  ])(
    'covers %s with FORCE ROW LEVEL SECURITY',
    (table) => {
      expect(sql).toContain(`ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY`);
      expect(sql).toContain(`ALTER TABLE "${table}" FORCE ROW LEVEL SECURITY`);
      expect(sql).toContain(`CREATE POLICY "tenant_isolation" ON "${table}"`);
    },
  );

  it('enforces one current ownership per unit at the database', () => {
    expect(sql).toContain('unit_ownerships_one_current_per_unit');
    expect(sql).toContain('WHERE "end_date" IS NULL');
  });

  it('enforces one open shift per terminal at the database', () => {
    expect(sql).toContain('parking_shifts_one_open_per_terminal');
    expect(sql).toContain("WHERE \"status\" = 'OPEN'");
  });

  it('enforces one open parking pass per property and plate at the database', () => {
    expect(sql).toContain('parking_passes_one_open_per_plate');
    expect(sql).toContain('ON "parking_passes" ("property_id", "plate_key")');
    expect(sql).toContain('WHERE "ended_at" IS NULL');
    expect(sql).toContain('num_nonnulls("lease_id", "ownership_id") <= 1');
  });

  describe('payment methods and destinations', () => {
    const rule = (table: string, name: string) =>
      block(sql, `ALTER TABLE "${table}" ADD CONSTRAINT "${name}"`, ');');
    /** The latest migration that adds the check is the one in force, and it must match this file. */
    const latestApplying = (table: string, name: string) => {
      const start = `ALTER TABLE "${table}" ADD CONSTRAINT "${name}"`;
      const applying = migrationsSql().filter((migration) => migration.includes(start));
      return block(applying[applying.length - 1], start, ');');
    };

    it('gives bank and e-wallet destinations an account pair and crypto a network and wallet', () => {
      const check = rule('payment_destinations', 'payment_destinations_type_fields');

      expect(check).toContain('"type" = \'CRYPTO\'');
      expect(check).toContain('"network" IS NOT NULL AND "wallet_address" IS NOT NULL');
      expect(check).toContain('"account_name" IS NOT NULL AND "account_number" IS NOT NULL');
      expect(latestApplying('payment_destinations', 'payment_destinations_type_fields')).toBe(check);
    });

    it('lets only an online payment name a destination and only a check carry check details', () => {
      const check = rule('payments', 'payments_method_details');

      expect(check).toContain('("destination_id" IS NULL OR "method" = \'ONLINE\')');
      expect(check).toContain('("method" = \'CHECK\' OR num_nonnulls("check_number", "check_bank", "check_date") = 0)');
      expect(latestApplying('payments', 'payments_method_details')).toBe(check);
    });

    it('lets a pass month paid through its bill be online without naming the destination itself', () => {
      const check = rule('parking_pass_payments', 'parking_pass_payments_method_details');

      expect(check).toContain('("method" <> \'ONLINE\' OR "destination_id" IS NOT NULL OR "bill_id" IS NOT NULL)');
      expect(latestApplying('parking_pass_payments', 'parking_pass_payments_method_details')).toBe(check);
      expect(sql).toContain('DROP CONSTRAINT IF EXISTS "parking_pass_payments_cash_or_destination"');
    });
  });

  it('ships the open-pass index in the migration that creates the table', () => {
    const applying = migrationsSql().filter((migration) => migration.includes('parking_passes_one_open_per_plate'));

    expect(applying).toHaveLength(1);
    expect(applying[0]).toContain('CREATE TABLE "parking_passes"');
    expect(applying[0]).toContain('WHERE "ended_at" IS NULL');
  });

  it('ships the open-stay and voided-stay indexes in a migration, as written here', () => {
    const indexes = (text: string) =>
      block(text, 'CREATE INDEX IF NOT EXISTS "parking_sessions_open_idx"', '  WHERE "voided_at" IS NOT NULL;');
    const applying = migrationsSql().filter((migration) => migration.includes('"parking_sessions_open_idx"'));

    expect(applying).toHaveLength(1);
    expect(indexes(applying[0])).toBe(indexes(sql));
    expect(indexes(sql)).toContain('WHERE "exit_at" IS NULL AND "voided_at" IS NULL');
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

  it.each(['privacy_notice_versions', 'privacy_consents'])('keeps %s append-only at the database', (table) => {
    expect(sql).toContain(`CREATE TRIGGER "${table}_append_only"`);
    expect(sql).toContain(`BEFORE UPDATE OR DELETE ON "${table}"`);
    expect(sql).toContain(`BEFORE TRUNCATE ON "${table}"`);
    expect(sql).toContain('EXECUTE FUNCTION "privacy_records_reject_change"()');
  });

  describe('one Residence Care agreement per login and notice version', () => {
    const PER_RESIDENT_INDEX = 'privacy_consents_one_app_consent_per_version';
    const perLoginIndex = (text: string) =>
      block(text, `DROP INDEX IF EXISTS "${PER_RESIDENT_INDEX}";`, ');');

    it('is enforced at the database, and an app agreement always names its login', () => {
      expect(perLoginIndex(sql)).toContain('CREATE UNIQUE INDEX "privacy_consents_one_app_consent_per_login"');
      expect(perLoginIndex(sql)).toContain('ON "privacy_consents" ("resident_id", "notice_version_id", "recorded_by_id")');
      expect(perLoginIndex(sql)).toContain(`WHERE "source" = 'TENANT_APP'`);
      expect(sql).not.toContain(`CREATE UNIQUE INDEX "${PER_RESIDENT_INDEX}"`);
      // NULLs never collide in a unique index, so a nameless app agreement would slip past it.
      expect(perLoginIndex(sql)).toContain(`"source" <> 'TENANT_APP' OR "recorded_by_id" IS NOT NULL`);
    });

    it('ships in the migration that replaces the one-per-resident index', () => {
      const replacing = migrationsSql().filter((migration) =>
        migration.includes('CREATE UNIQUE INDEX "privacy_consents_one_app_consent_per_login"'),
      );

      expect(replacing).toHaveLength(1);
      expect(perLoginIndex(replacing[0])).toBe(perLoginIndex(sql));
    });

    it('ships the privacy tables with their policies and triggers in the migration that creates them', () => {
      const applying = migrationsSql().filter((migration) => migration.includes('CREATE TABLE "privacy_consents"'));
      const marker = '-- RLS, checks, and append-only triggers for the new tenant-owned tables';
      const current = sql.replace(/\r\n/g, '\n');

      expect(applying).toHaveLength(1);
      // Every statement still stands except the one-per-resident index, which the per-login one replaced.
      const statements = applying[0]
        .slice(applying[0].indexOf(marker))
        .split(/\r?\n/)
        .slice(1)
        .join('\n')
        .trim()
        .split(/\n\s*\n/)
        .filter((statement) => !statement.includes(PER_RESIDENT_INDEX));
      expect(statements.length).toBeGreaterThan(10);
      for (const statement of statements) expect(current).toContain(statement);
    });
  });

  describe('bill billing source', () => {
    const GUARD_START = 'CREATE UNIQUE INDEX "bills_one_per_source_type_period"';
    const GUARD_END = '  WHERE "billing_period" IS NOT NULL';
    const sourceCheck = () =>
      block(sql, 'ALTER TABLE "bills" ADD CONSTRAINT "bills_one_billing_source"', ');');
    const sourceGuard = () => block(sql, GUARD_START, GUARD_END);

    it('rejects both a bill with lease and ownership and a bill with neither', () => {
      expect(sourceCheck()).toContain('num_nonnulls("lease_id", "ownership_id") = 1');
      expect(sql).toContain('ALTER TABLE "bills" DROP CONSTRAINT IF EXISTS "bills_one_billing_source";');
    });

    it('keeps one bill per ownership, type, and period, and one per lease', () => {
      expect(sourceGuard()).toContain(
        'ON "bills" ("lease_id", "ownership_id", "type", "billing_period") NULLS NOT DISTINCT',
      );
      expect(sourceGuard()).toContain('WHERE "billing_period" IS NOT NULL');
      expect(sql).toContain('DROP INDEX IF EXISTS "bills_one_per_source_type_period";');
    });

    it('leaves parking pass bills to the one-per-pass-and-period unique', () => {
      expect(sourceGuard()).toContain('WHERE "billing_period" IS NOT NULL AND "parking_pass_id" IS NULL');
      const passGuard = block(sql, 'CREATE UNIQUE INDEX "bills_one_per_pass_period"', '  WHERE');
      expect(passGuard).toContain('ON "bills" ("parking_pass_id", "billing_period")');
      expect(sql).toContain('DROP INDEX IF EXISTS "bills_parking_pass_id_billing_period_key";');
    });

    it('counts only bills that are not cancelled, so a cancelled bill frees its period', () => {
      expect(sourceGuard()).toContain('AND "status" <> \'CANCELLED\';');
      expect(block(sql, 'CREATE UNIQUE INDEX "bills_one_per_pass_period"', '  WHERE')).toContain(
        'WHERE "parking_pass_id" IS NOT NULL AND "status" <> \'CANCELLED\';',
      );
      const guards = migrationsSql().filter((migration) => migration.includes('CREATE UNIQUE INDEX "bills_one_per_pass_period"'));
      expect(guards.length).toBeGreaterThan(0);
      expect(block(guards[guards.length - 1], 'CREATE UNIQUE INDEX "bills_one_per_pass_period"', '  WHERE')).toBe(
        block(sql, 'CREATE UNIQUE INDEX "bills_one_per_pass_period"', '  WHERE'),
      );
    });

    it('requires a reason and a time on a cancelled bill, and on no other', () => {
      const check = block(sql, 'ALTER TABLE "bills" ADD CONSTRAINT "bills_cancellation_details"', ');');
      expect(check).toContain('("status" = \'CANCELLED\') = ("cancelled_at" IS NOT NULL AND "cancellation_reason" IS NOT NULL)');
      const applying = migrationsSql().filter((migration) => migration.includes('"bills_cancellation_details" CHECK'));
      expect(applying).toHaveLength(1);
      expect(block(applying[0], 'ALTER TABLE "bills" ADD CONSTRAINT "bills_cancellation_details"', ');')).toBe(check);
    });

    it('is applied by a migration exactly as written here', () => {
      const migrations = migrationsSql();
      const applying = migrations.filter((migration) => migration.includes('bills_one_billing_source'));
      const guards = migrations.filter((migration) => migration.includes(GUARD_START));

      expect(applying).toHaveLength(1);
      expect(block(applying[0], 'ALTER TABLE "bills" ADD CONSTRAINT "bills_one_billing_source"', ');')).toBe(
        sourceCheck(),
      );
      // The latest migration that builds the guard is the one in force.
      expect(block(guards[guards.length - 1], GUARD_START, GUARD_END)).toBe(sourceGuard());
    });

    it('drops the lease-only unique it replaces', () => {
      const migrations = migrationsSql();
      const legacy = migrations.find((migration) =>
        migration.includes('DROP INDEX "bills_lease_id_type_billing_period_key";'),
      );

      expect(legacy).toBeDefined();
      expect(migrations.filter((migration) => migration.includes('bills_one_billing_source'))).toHaveLength(1);
      expect(legacy).not.toContain('bills_one_billing_source');
    });

    it('keeps one late fee per rent bill through the unique source rent bill', () => {
      const migrations = migrationsSql();

      expect(migrations.some((sql) => sql.includes('CREATE UNIQUE INDEX "bills_source_rent_bill_id_key"'))).toBe(true);
      expect(migrations.some((sql) => /DROP INDEX[^;]*"bills_source_rent_bill_id_key"/.test(sql))).toBe(false);
    });
  });

  describe('building notices and request comments', () => {
    const TABLES = ['maintenance_request_comments', 'announcements', 'announcement_units'];
    const createdIn = (table: string) =>
      migrationsSql().filter((migration) => migration.includes(`CREATE TABLE "${table}"`));

    it.each(TABLES)('ships the policy on %s in the migration that creates it, as written here', (table) => {
      const policy = (text: string) =>
        block(text, `ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY`, '  WITH CHECK');
      const [migration, ...others] = createdIn(table);

      expect(others).toEqual([]);
      expect(policy(migration)).toBe(policy(sql));
      expect(policy(sql)).toContain(`USING ("organization_id" = current_setting('app.current_org_id', true))`);
    });

    it.each([
      ['announcements', 'announcements_audience_names_its_property', `("audience" = 'ORGANIZATION') = ("property_id" IS NULL)`],
      ['maintenance_request_comments', 'maintenance_request_comments_internal_is_by_staff', 'NOT ("is_internal" AND "by_resident")'],
    ])('keeps the %s check %s', (table, name, condition) => {
      const check = (text: string) => block(text, `ALTER TABLE "${table}" ADD CONSTRAINT "${name}"`, ');');

      expect(check(sql)).toContain(condition);
      expect(check(createdIn(table)[0])).toBe(check(sql));
    });
  });

  describe('maintenance request checks', () => {
    const rule = (name: string) =>
      block(sql, `ALTER TABLE "maintenance_requests" ADD CONSTRAINT "${name}"`, ');');

    it('refuses a status that skips a step, and lets a reopened request keep its last round', () => {
      const check = rule('maintenance_requests_status_is_consistent');

      expect(check).toContain(`("status" = 'RESOLVED' AND "started_at" IS NOT NULL AND "resolved_at" IS NOT NULL)`);
      expect(check).toContain(
        `("status" = 'OPEN' AND "started_at" IS NOT NULL AND "resolved_at" IS NOT NULL AND "reopened_at" IS NOT NULL)`,
      );
    });

    it('wants a reason for a staff cancellation and a note for a reopening', () => {
      expect(rule('maintenance_requests_cancellation_is_complete')).toContain(
        '("cancelled_by_resident" OR "cancel_reason" IS NOT NULL)',
      );
      expect(rule('maintenance_requests_reopening_has_note')).toContain(
        '("reopened_at" IS NULL) = ("reopen_note" IS NULL)',
      );
    });

    it('caps every photo set at three', () => {
      const check = rule('maintenance_requests_at_most_three_photos');

      expect(check).toContain('cardinality("photo_keys") <= 3');
      expect(check).toContain('cardinality("resolution_photo_keys") <= 3');
      expect(check).toContain('cardinality("reopen_photo_keys") <= 3');
    });

    it.each([
      'maintenance_requests_status_is_consistent',
      'maintenance_requests_cancellation_is_complete',
      'maintenance_requests_reopening_has_note',
      'maintenance_requests_at_most_three_photos',
    ])('ships %s as written here in the latest migration that adds it', (name) => {
      const start = `ALTER TABLE "maintenance_requests" ADD CONSTRAINT "${name}"`;
      const applying = migrationsSql().filter((migration) => migration.includes(start));

      expect(block(applying[applying.length - 1], start, ');')).toBe(rule(name));
    });

    it('adds the CANCELLED value in an earlier migration than the check that names it', () => {
      const migrations = migrationsSql();
      const adds = migrations.findIndex((sql) => sql.includes(`"MaintenanceRequestStatus" ADD VALUE 'CANCELLED'`));
      const names = migrations.findIndex((sql) => sql.includes('maintenance_requests_cancellation_is_complete'));

      expect(adds).toBeGreaterThan(-1);
      expect(names).toBeGreaterThan(adds);
    });
  });
});
