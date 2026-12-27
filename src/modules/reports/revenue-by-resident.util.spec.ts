import { RevenueBasis } from './dto/revenue-by-resident-query.dto';
import { ResidentLines, ResidentRow, ResidentSubtotal, RevenueRow, groupByResident, totalsOf } from './revenue-by-resident.util';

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

const residentRow = (residentId: string, overrides: Partial<RevenueRow> = {}): ResidentRow => ({
  residentId,
  row: row(overrides),
});

const subtotal = (
  residentId: string,
  residentName: string,
  overrides: Partial<ResidentSubtotal> = {},
): ResidentSubtotal => ({ residentId, residentName, rowCount: 1, amount: '10000.00', paid: '10000.00', balance: '0.00', ...overrides });

const ANA = subtotal('t1', 'Ana Reyes');

describe('revenue-by-resident.util', () => {
  describe('groupByResident', () => {
    it('collects every row of a tenant under one group', () => {
      const groups = groupByResident({
        rows: [residentRow('t1', { id: 'b1' }), residentRow('t2', { id: 'b2' }), residentRow('t1', { id: 'b3' })],
        subtotals: [ANA, subtotal('t2', 'Ben Cruz')],
      });

      expect(groups).toHaveLength(2);
      expect(groups[0].residentName).toBe('Ana Reyes');
      expect(groups[0].rows.map((r) => r.id)).toEqual(['b1', 'b3']);
    });

    it('orders groups by tenant name and rows by date', () => {
      const groups = groupByResident({
        rows: [
          residentRow('t2', { id: 'b1' }),
          residentRow('t1', { id: 'b2', date: '2026-11-20' }),
          residentRow('t1', { id: 'b3', date: '2026-11-02' }),
        ],
        subtotals: [subtotal('t2', 'Zoe Santos'), ANA],
      });

      expect(groups.map((g) => g.residentName)).toEqual(['Ana Reyes', 'Zoe Santos']);
      expect(groups[0].rows.map((r) => r.date)).toEqual(['2026-11-02', '2026-11-20']);
    });

    it('breaks same-day ties on id so two identical runs match', () => {
      const groups = groupByResident({
        rows: [residentRow('t1', { id: 'b9' }), residentRow('t1', { id: 'b1' })],
        subtotals: [ANA],
      });

      expect(groups[0].rows.map((r) => r.id)).toEqual(['b1', 'b9']);
    });

    it('keeps two tenants with the same name apart, always in the same order', () => {
      const lines: ResidentLines = {
        rows: [residentRow('t2', { id: 'b2' }), residentRow('t1', { id: 'b1' })],
        subtotals: [subtotal('t2', 'Ana Reyes'), ANA],
      };

      expect(groupByResident(lines).map((g) => [g.residentId, g.rows.length])).toEqual([
        ['t1', 1],
        ['t2', 1],
      ]);
    });

    it('passes the subtotals on, with paid and balance null on the collected basis', () => {
      const [billed, collected] = groupByResident({
        rows: [],
        subtotals: [
          subtotal('t1', 'Ana Reyes', { amount: '12500.50', paid: '6500.50', balance: '6000.00' }),
          subtotal('t2', 'Ben Cruz', { amount: '900.00', paid: null, balance: null }),
        ],
      });

      expect(billed).toMatchObject({ subtotal: '12500.50', subtotalPaid: '6500.50', subtotalBalance: '6000.00' });
      expect(collected).toMatchObject({ subtotal: '900.00', subtotalPaid: null, subtotalBalance: null });
    });
  });

  describe('totalsOf', () => {
    it('adds up every group and counts the rows', () => {
      const groups = groupByResident({
        rows: [residentRow('t1', { id: 'b1' }), residentRow('t2', { id: 'b2' })],
        subtotals: [ANA, subtotal('t2', 'Ben Cruz', { amount: '5000.25', paid: '0.00', balance: '5000.25' })],
      });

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
