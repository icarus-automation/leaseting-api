import { buildParkingPeakHours, parkingHourCountsSql } from './parking-peak-hours.util';

const WINDOW = { from: '2026-11-02', to: '2026-11-03' };
const START = new Date('2026-11-01T16:00:00.000Z');
const END = new Date('2026-11-03T16:00:00.000Z');

/** The query text on one line, so a fragment reads the same wherever the template broke it. */
const flat = (sql: string) => sql.replace(/\s+/g, ' ').trim();

describe('buildParkingPeakHours', () => {
  it('fills all 24 hours in order and totals both sides', () => {
    const result = buildParkingPeakHours(
      [
        { kind: 'arrival', hour: 8, stays: 3 },
        { kind: 'exit', hour: 8, stays: 1 },
        { kind: 'exit', hour: 17, stays: 4 },
        { kind: 'arrival', hour: 0, stays: 2 },
      ],
      WINDOW,
    );

    expect(result.from).toBe('2026-11-02');
    expect(result.to).toBe('2026-11-03');
    expect(result.hours).toHaveLength(24);
    expect(result.hours.map((slot) => slot.hour)).toEqual(Array.from({ length: 24 }, (_, hour) => hour));
    expect(result.hours[0]).toEqual({ hour: 0, arrivals: 2, exits: 0 });
    expect(result.hours[8]).toEqual({ hour: 8, arrivals: 3, exits: 1 });
    expect(result.hours[17]).toEqual({ hour: 17, arrivals: 0, exits: 4 });
    expect(result.hours[12]).toEqual({ hour: 12, arrivals: 0, exits: 0 });
    expect({ arrivals: result.arrivals, exits: result.exits }).toEqual({ arrivals: 5, exits: 5 });
  });

  it('answers every hour at zero when the range had no stays', () => {
    const result = buildParkingPeakHours([], WINDOW);

    expect(result.hours.every((slot) => slot.arrivals === 0 && slot.exits === 0)).toBe(true);
    expect({ arrivals: result.arrivals, exits: result.exits }).toEqual({ arrivals: 0, exits: 0 });
  });

  it('ignores an hour outside the clock rather than growing the day', () => {
    const result = buildParkingPeakHours([{ kind: 'arrival', hour: 24, stays: 9 }], WINDOW);

    expect(result.hours).toHaveLength(24);
    expect(result.arrivals).toBe(0);
  });
});

describe('parkingHourCountsSql', () => {
  const base = { organizationId: 'org-1', start: START, end: END, scopePropertyIds: null };

  it('buckets arrivals by entry and exits by exit, on the Manila clock, without voided stays', () => {
    const query = parkingHourCountsSql(base);
    const sql = flat(query.sql);

    expect(sql).toContain("SELECT 'arrival' AS kind, EXTRACT(HOUR FROM s.entry_at + make_interval(hours => ?::int))::int AS hour");
    expect(sql).toContain("SELECT 'exit' AS kind, EXTRACT(HOUR FROM s.exit_at + make_interval(hours => ?::int))::int AS hour");
    expect(sql).toContain("s.entry_at >= (?::timestamptz AT TIME ZONE 'UTC') AND s.entry_at < (?::timestamptz AT TIME ZONE 'UTC')");
    expect(sql).toContain("s.exit_at >= (?::timestamptz AT TIME ZONE 'UTC') AND s.exit_at < (?::timestamptz AT TIME ZONE 'UTC')");
    expect(sql.match(/s\.status <> 'VOID'/g)).toHaveLength(2);
    expect(sql.match(/s\.organization_id = \?/g)).toHaveLength(2);
    expect(query.values).toEqual(
      expect.arrayContaining([8, 'org-1', '2026-11-01T16:00:00.000Z', '2026-11-03T16:00:00.000Z']),
    );
    expect(sql).not.toContain('terminal_id = ?');
    expect(sql).not.toContain('parking_terminals');
  });

  it('adds the terminal, property, and property limit filters to both halves', () => {
    const query = parkingHourCountsSql({
      ...base,
      terminalId: 'terminal-1',
      propertyId: 'prop-1',
      scopePropertyIds: ['prop-1', 'prop-2'],
    });
    const sql = flat(query.sql);

    expect(sql.match(/s\.terminal_id = \?/g)).toHaveLength(2);
    const terminalsAt = (marks: string) =>
      `s.terminal_id IN (SELECT id FROM parking_terminals WHERE property_id IN (${marks}))`;
    expect(sql.split(terminalsAt('?'))).toHaveLength(3);
    expect(sql.split(terminalsAt('?,?'))).toHaveLength(3);
    expect(query.values).toEqual(expect.arrayContaining(['terminal-1', 'prop-1', 'prop-2']));
  });

  it('matches nothing for a caller limited to no property at all', () => {
    const sql = flat(parkingHourCountsSql({ ...base, scopePropertyIds: [] }).sql);

    expect(sql.match(/AND FALSE AND/g)).toHaveLength(2);
  });
});
