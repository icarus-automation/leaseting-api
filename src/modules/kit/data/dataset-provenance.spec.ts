import { leasesDataset } from './leases.dataset';
import { paymentsDataset } from './payments.dataset';
import { propertiesDataset } from './properties.dataset';
import { tenantsDataset } from './tenants.dataset';
import { unitsDataset } from './units.dataset';
import { unpaidBillsDataset } from './unpaid-bills.dataset';

/**
 * The provenance line has one job: never describe a filter that did not run.
 *
 * A document once carried "only tenants with a balance greater than zero are
 * included" over six rows, two of them at ₱0.00, because a language model
 * wrote that sentence. These check the replacement — a line the query writes
 * about itself — including the case the old bug came from: a filter the
 * planner asked for that the schema threw away.
 */
describe('describeFilters', () => {
  const DATASETS = [
    unpaidBillsDataset,
    paymentsDataset,
    tenantsDataset,
    leasesDataset,
    unitsDataset,
    propertiesDataset,
  ];

  it('every dataset says something about an unfiltered read', () => {
    // A blank line under a table is worse than none: it reads as a rendering
    // fault rather than as "this is everything".
    for (const dataset of DATASETS) {
      expect(dataset.describeFilters({}).length).toBeGreaterThan(0);
    }
  });

  it('never trails punctuation, so the phrases join cleanly', () => {
    for (const dataset of DATASETS) {
      for (const phrase of dataset.describeFilters({})) {
        expect(phrase).not.toMatch(/[.;,]$/);
        expect(phrase.trim()).toBe(phrase);
      }
    }
  });

  describe('tenants', () => {
    it('claims the balance filter only when it was applied', () => {
      expect(tenantsDataset.describeFilters({ hasBalance: true })).toContain(
        'tenants carrying a balance',
      );
      expect(tenantsDataset.describeFilters({})).toContain('all tenants');
    });

    it('does not claim it when the planner sent something unusable', () => {
      // The exact shape of the original bug: a filter asserted in prose that
      // the query never ran. Zod drops it, so the line must drop it too.
      expect(tenantsDataset.describeFilters({ hasBalance: 'maybe' })).toContain('all tenants');
      expect(tenantsDataset.describeFilters({ hasBalance: 'false' })).toContain('all tenants');
    });

    it('quotes the name it actually searched on', () => {
      expect(tenantsDataset.describeFilters({ search: 'Maria Santos' })).toContain(
        'name matching "Maria Santos"',
      );
    });

    it('says nothing about a property when the id was invented', () => {
      // An id that is not a uuid is dropped before the query, so a document
      // saying "one property" over the whole portfolio would be a lie.
      const applied = tenantsDataset.describeFilters({ propertyId: 'the-sunrise-property' });
      expect(applied).not.toContain('one property');
    });

    it('says so when it read archived records', () => {
      expect(tenantsDataset.describeFilters({ scope: 'archived' })).toContain(
        'archived records only',
      );
    });
  });

  describe('unpaid_bills', () => {
    it('always states the standing scope, filters or not', () => {
      expect(unpaidBillsDataset.describeFilters({})[0]).toBe('bills with a balance outstanding');
    });

    it('names the as-of date every time, since every balance depends on it', () => {
      expect(unpaidBillsDataset.describeFilters({}).join(' ')).toMatch(/as of \w{3} \d{1,2}, \d{4}/);
    });

    it('reports the overdue-only narrowing that keeps future bills out', () => {
      expect(unpaidBillsDataset.describeFilters({ overdueOnly: true })).toContain(
        'past their due date only',
      );
      expect(unpaidBillsDataset.describeFilters({})).not.toContain('past their due date only');
    });

    it('reports a days-overdue floor', () => {
      expect(unpaidBillsDataset.describeFilters({ minDaysOverdue: 30 })).toContain(
        'at least 30 days overdue',
      );
    });

    it('never dates a statement in the future', () => {
      const applied = unpaidBillsDataset.describeFilters({ asOf: '2999-01-01' }).join(' ');
      expect(applied).not.toContain('2999');
    });
  });

  describe('leases', () => {
    it('states the default horizon rather than leaving it implied', () => {
      // "Which leases end soon" silently means 90 days. A reader who is not
      // told that reads the list as every lease there is.
      expect(leasesDataset.describeFilters({})).toEqual([
        'leases in force',
        'ending within 90 days',
      ]);
    });

    it('drops the horizon for a backward-looking read', () => {
      expect(leasesDataset.describeFilters({ status: 'ended' })).toEqual([
        'leases that have ended or been terminated',
      ]);
    });

    it('states a horizon the request asked for', () => {
      expect(leasesDataset.describeFilters({ status: 'all', withinDays: 30 })).toContain(
        'ending within 30 days',
      );
    });
  });

  describe('units', () => {
    it('says which side of the occupancy split it read', () => {
      expect(unitsDataset.describeFilters({ occupancy: 'vacant' })).toContain('vacant units only');
      expect(unitsDataset.describeFilters({})).toContain('every unit');
    });
  });

  describe('payments', () => {
    it('states the window, which otherwise defaults invisibly', () => {
      expect(paymentsDataset.describeFilters({}).join(' ')).toMatch(
        /\w{3} \d{1,2}, \d{4} to \w{3} \d{1,2}, \d{4}/,
      );
    });

    it('names a method filter it applied', () => {
      expect(paymentsDataset.describeFilters({ method: 'GCASH' })).toContain('GCash only');
    });
  });
});
