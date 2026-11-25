import { leasesDataset } from './leases.dataset';
import { onTimePayersDataset } from './on-time-payers.dataset';
import { outstandingBalanceDataset } from './outstanding-balance.dataset';
import { paymentsDataset } from './payments.dataset';
import { propertiesDataset } from './properties.dataset';
import { residentsDataset } from './residents.dataset';
import { residentAccountDataset } from './resident-account.dataset';
import { unitsDataset } from './units.dataset';
import { unpaidBillsDataset } from './unpaid-bills.dataset';

describe('describeFilters', () => {
  const DATASETS = [
    unpaidBillsDataset,
    outstandingBalanceDataset,
    onTimePayersDataset,
    residentAccountDataset,
    paymentsDataset,
    residentsDataset,
    leasesDataset,
    unitsDataset,
    propertiesDataset,
  ];

  it('every dataset says something about an unfiltered read', () => {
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

  describe('residents', () => {
    it('claims the balance filter only when it was applied', () => {
      expect(residentsDataset.describeFilters({ hasBalance: true })).toContain(
        'tenants carrying a balance',
      );
      expect(residentsDataset.describeFilters({})).toContain('all tenants');
    });

    it('does not claim it when the planner sent something unusable', () => {
      expect(residentsDataset.describeFilters({ hasBalance: 'maybe' })).toContain('all tenants');
      expect(residentsDataset.describeFilters({ hasBalance: 'false' })).toContain('all tenants');
    });

    it('says how many tenants it was narrowed to by id', () => {
      expect(
        residentsDataset.describeFilters({ residentIds: ['c3a9d7e1-8b42-4f6c-a0d5-2e7b9c1f4a86'] }),
      ).toContain('one tenant');
    });

    it('claims no name filter: a typed name is settled to ids before any dataset runs', () => {
      const applied = residentsDataset.describeFilters({ search: 'Maria Santos' });
      expect(applied.join(' ')).not.toContain('Maria Santos');
      expect(applied).toContain('all tenants');
    });

    it('claims no tenant filter when the planner sent ids that are not ids', () => {
      expect(residentsDataset.describeFilters({ residentIds: ['maria'] })).not.toContain('one tenant');
    });

    it('says nothing about a property when the id was invented', () => {
      const applied = residentsDataset.describeFilters({ propertyId: 'the-sunrise-property' });
      expect(applied).not.toContain('one property');
    });

    it('says so when it read archived records', () => {
      expect(residentsDataset.describeFilters({ scope: 'archived' })).toContain(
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
      expect(paymentsDataset.describeFilters({ method: 'ONLINE' })).toContain('Online only');
    });
  });
});
