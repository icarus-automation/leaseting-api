import { RevenueBasis } from './dto/revenue-by-resident-query.dto';
import { RevenueRow, ResidentRow, groupByResident, totalsOf } from './revenue-by-resident.util';

const row = (overrides: Partial<RevenueRow> = {}): RevenueRow => ({
  id: 'bill-1',
  date: '2026-11-05',
  kind: 'Rent',
  memo: 'Rent — November 2026',
  unitLabel: 'Unit 3B · Sunrise Tower',
  amount: '10000.00',
  paid: '10000.00',
  balance: '0.00',
  referenceNo: null,
  ...overrides,
});

const residentRow = (residentId: string, residentName: string, overrides: Partial<RevenueRow> = {}): ResidentRow => ({
  residentId,
  residentName,
  row: row(overrides),
});

describe('revenue-by-resident.util', () => {
  describe('groupByResident', () => {
    it('collects every row of a tenant under one group', () => {
      const groups = groupByResident(
        [
          residentRow('t1', 'Ana Reyes', { id: 'b1' }),
          residentRow('t2', 'Ben Cruz', { id: 'b2' }),
          residentRow('t1', 'Ana Reyes', { id: 'b3' }),
        ],
        RevenueBasis.BILLED,
      );

      expect(groups).toHaveLength(2);
      expect(groups[0].residentName).toBe('Ana Reyes');
      expect(groups[0].rows.map((r) => r.id)).toEqual(['b1', 'b3']);
    });

    it('orders groups by tenant name and rows by date', () => {
      const groups = groupByResident(
        [
          residentRow('t2', 'Zoe Santos', { id: 'b1' }),
          residentRow('t1', 'Ana Reyes', { id: 'b2', date: '2026-11-20' }),
          residentRow('t1', 'Ana Reyes', { id: 'b3', date: '2026-11-02' }),
        ],
        RevenueBasis.BILLED,
      );

      expect(groups.map((g) => g.residentName)).toEqual(['Ana Reyes', 'Zoe Santos']);
      expect(groups[0].rows.map((r) => r.date)).toEqual(['2026-11-02', '2026-11-20']);
    });

    it('breaks same-day ties on id so two identical runs match', () => {
      const groups = groupByResident(
        [
          residentRow('t1', 'Ana Reyes', { id: 'b9', date: '2026-11-05' }),
          residentRow('t1', 'Ana Reyes', { id: 'b1', date: '2026-11-05' }),
        ],
        RevenueBasis.BILLED,
      );

      expect(groups[0].rows.map((r) => r.id)).toEqual(['b1', 'b9']);
    });

    it('subtotals amount, paid, and balance on the billed basis', () => {
      const groups = groupByResident(
        [
          residentRow('t1', 'Ana Reyes', { id: 'b1', amount: '10000.00', paid: '4000.00', balance: '6000.00' }),
          residentRow('t1', 'Ana Reyes', { id: 'b2', amount: '2500.50', paid: '2500.50', balance: '0.00' }),
        ],
        RevenueBasis.BILLED,
      );

      expect(groups[0].subtotal).toBe('12500.50');
      expect(groups[0].subtotalPaid).toBe('6500.50');
      expect(groups[0].subtotalBalance).toBe('6000.00');
    });

    it('leaves the paid and balance subtotals off the collected basis', () => {
      const groups = groupByResident(
        [residentRow('t1', 'Ana Reyes', { paid: null, balance: null, amount: '900.00' })],
        RevenueBasis.COLLECTED,
      );

      expect(groups[0].subtotal).toBe('900.00');
      expect(groups[0].subtotalPaid).toBeNull();
      expect(groups[0].subtotalBalance).toBeNull();
    });
  });

  describe('totalsOf', () => {
    it('adds up every group and counts the rows', () => {
      const groups = groupByResident(
        [
          residentRow('t1', 'Ana Reyes', { id: 'b1', amount: '10000.00', paid: '10000.00', balance: '0.00' }),
          residentRow('t2', 'Ben Cruz', { id: 'b2', amount: '5000.25', paid: '0.00', balance: '5000.25' }),
        ],
        RevenueBasis.BILLED,
      );

      expect(totalsOf(groups, RevenueBasis.BILLED)).toEqual({
        total: '15000.25',
        totalPaid: '10000.00',
        totalBalance: '5000.25',
        rowCount: 2,
      });
    });

    it('reports zeroes rather than blanks for an empty report', () => {
      expect(totalsOf([], RevenueBasis.BILLED)).toEqual({
        total: '0.00',
        totalPaid: '0.00',
        totalBalance: '0.00',
        rowCount: 0,
      });
    });
  });
});
