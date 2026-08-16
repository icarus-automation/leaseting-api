import { buildDigest } from './dataset-digest.util';
import { fixtureResult, fixtureRow } from './dataset-fixture';

describe('buildDigest', () => {
  it('leads with the dataset and says the list is complete', () => {
    const digest = buildDigest(fixtureResult([fixtureRow()]));
    expect(digest).toContain('Fixture Rows — 1 row, this is all of them');
  });

  it('says outright when rows were left out, so the reply can too', () => {
    const digest = buildDigest(fixtureResult([fixtureRow(), fixtureRow()], true));
    expect(digest).toContain('first 2 rows, more were left out');
  });

  it('renders only the default columns, not every column the dataset has', () => {
    const digest = buildDigest(fixtureResult([fixtureRow()]));
    expect(digest).toContain('Tenant | Due Date | Balance');
    expect(digest).not.toContain('Days Overdue');
  });

  it('formats values the same way the document would', () => {
    const digest = buildDigest(fixtureResult([fixtureRow()]));
    expect(digest).toContain('Maria Santos | Jul 5, 2026 | ₱12,500.00');
  });

  it('does the addition itself rather than leaving it to the model', () => {
    const digest = buildDigest(
      fixtureResult([fixtureRow(), fixtureRow({ balance: 7500 })]),
    );
    expect(digest).toContain('Totals — Balance: ₱20,000.00');
  });

  it('qualifies a total that only covers the rows it was shown', () => {
    const digest = buildDigest(fixtureResult([fixtureRow()], true));
    expect(digest).toContain('Totals (of the rows shown only)');
  });

  it('states an empty result plainly instead of returning a bare header', () => {
    expect(buildDigest(fixtureResult([]))).toContain('(no rows matched)');
  });

  it('clips a runaway cell so one long note cannot crowd out the rows', () => {
    const digest = buildDigest(fixtureResult([fixtureRow({ tenantName: 'x'.repeat(200) })]));
    expect(digest).toContain('…');
    expect(digest.split('\n').every((line) => line.length < 200)).toBe(true);
  });
});
