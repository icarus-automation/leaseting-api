import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { ParkingRevenueGranularity } from './dto/filter-parking-revenue-trends.dto';
import {
  ParkingRevenueDay,
  buildParkingRevenueTrends,
  resolveParkingRevenueTrendWindow,
} from './parking-revenue-trends.util';

const pesos = (amount: string): Prisma.Decimal => new Prisma.Decimal(amount);

const session = (day: string, amount: string): ParkingRevenueDay => ({ day, amount: pesos(amount), source: 'session' });

const pass = (day: string, amount: string): ParkingRevenueDay => ({ day, amount: pesos(amount), source: 'pass' });

describe('resolveParkingRevenueTrendWindow', () => {
  const today = '2026-12-03';

  it('defaults to the last 30 Manila days, including today', () => {
    expect(resolveParkingRevenueTrendWindow({}, today)).toEqual({
      granularity: ParkingRevenueGranularity.DAILY,
      from: '2026-11-04',
      to: '2026-12-03',
    });
  });

  it('defaults a weekly chart to twelve Monday-start weeks ending today', () => {
    expect(resolveParkingRevenueTrendWindow({ granularity: ParkingRevenueGranularity.WEEKLY }, today)).toEqual({
      granularity: ParkingRevenueGranularity.WEEKLY,
      from: '2026-09-14',
      to: '2026-12-03',
    });
  });

  it('defaults a monthly chart to twelve months ending this month', () => {
    expect(resolveParkingRevenueTrendWindow({ granularity: ParkingRevenueGranularity.MONTHLY }, today)).toEqual({
      granularity: ParkingRevenueGranularity.MONTHLY,
      from: '2026-01-01',
      to: '2026-12-03',
    });
  });

  it('fills an omitted end with today and an omitted start from that end', () => {
    expect(resolveParkingRevenueTrendWindow({ from: '2026-12-01' }, today).to).toBe(today);
    expect(
      resolveParkingRevenueTrendWindow({ granularity: ParkingRevenueGranularity.DAILY, to: '2026-06-15' }, today).from,
    ).toBe('2026-05-17');
  });

  it('rejects a range that ends before it starts, and a date that is not a day', () => {
    expect(() => resolveParkingRevenueTrendWindow({ from: '2026-12-04', to: '2026-12-03' }, today)).toThrow(
      BadRequestException,
    );
    expect(() => resolveParkingRevenueTrendWindow({ from: '2026-02-31', to: '2026-03-01' }, today)).toThrow(
      BadRequestException,
    );
  });

  it('rejects a daily range longer than a year of buckets', () => {
    expect(() => resolveParkingRevenueTrendWindow({ from: '2024-01-01', to: '2026-01-01' }, today)).toThrow(
      /at most 366 days/,
    );
  });
});

describe('buildParkingRevenueTrends', () => {
  const window = {
    granularity: ParkingRevenueGranularity.DAILY,
    from: '2026-12-01',
    to: '2026-12-03',
  };

  it('puts session and pass money on its day, adds a day that has several rows, and keeps the empty days', () => {
    const trends = buildParkingRevenueTrends(
      [
        session('2026-12-02', '120.50'),
        session('2026-12-03', '80.00'),
        pass('2026-12-02', '1500.00'),
        pass('2026-12-03', '50.00'),
        pass('2026-12-03', '-250.00'),
        // Outside the window: never counted, even if a query returns it.
        session('2026-12-04', '999.00'),
      ],
      window,
    );

    expect(trends.points).toEqual([
      {
        bucket: '2026-12-01',
        startsOn: '2026-12-01',
        endsOn: '2026-12-01',
        sessionRevenue: '0.00',
        passRevenue: '0.00',
        revenue: '0.00',
      },
      {
        bucket: '2026-12-02',
        startsOn: '2026-12-02',
        endsOn: '2026-12-02',
        sessionRevenue: '120.50',
        passRevenue: '1500.00',
        revenue: '1620.50',
      },
      {
        bucket: '2026-12-03',
        startsOn: '2026-12-03',
        endsOn: '2026-12-03',
        sessionRevenue: '80.00',
        passRevenue: '-200.00',
        revenue: '-120.00',
      },
    ]);
    expect(trends.total).toBe('1500.50');
  });

  it('groups a week from Monday and clips the point to the requested days', () => {
    const trends = buildParkingRevenueTrends(
      [
        session('2026-11-30', '10.00'),
        pass('2026-12-02', '1500.00'),
        session('2026-12-06', '5.00'),
        pass('2026-12-07', '70.00'),
      ],
      { granularity: ParkingRevenueGranularity.WEEKLY, from: '2026-12-02', to: '2026-12-07' },
    );

    expect(trends.points).toEqual([
      {
        bucket: '2026-11-30',
        startsOn: '2026-12-02',
        endsOn: '2026-12-06',
        sessionRevenue: '5.00',
        passRevenue: '1500.00',
        revenue: '1505.00',
      },
      {
        bucket: '2026-12-07',
        startsOn: '2026-12-07',
        endsOn: '2026-12-07',
        sessionRevenue: '0.00',
        passRevenue: '70.00',
        revenue: '70.00',
      },
    ]);
    expect(trends.total).toBe('1575.00');
  });

  it('keeps an empty week between two weeks that took money', () => {
    const trends = buildParkingRevenueTrends(
      [session('2026-11-16', '40.00'), pass('2026-11-30', '1500.00')],
      { granularity: ParkingRevenueGranularity.WEEKLY, from: '2026-11-16', to: '2026-12-06' },
    );

    expect(trends.points.map((point) => [point.bucket, point.revenue])).toEqual([
      ['2026-11-16', '40.00'],
      ['2026-11-23', '0.00'],
      ['2026-11-30', '1500.00'],
    ]);
  });

  it('puts a year-boundary week on the Monday it starts, and the next week after Sunday', () => {
    const trends = buildParkingRevenueTrends(
      [pass('2026-01-01', '1500.00'), session('2026-01-05', '25.00')],
      { granularity: ParkingRevenueGranularity.WEEKLY, from: '2025-12-29', to: '2026-01-05' },
    );

    expect(trends.points).toEqual([
      {
        bucket: '2025-12-29',
        startsOn: '2025-12-29',
        endsOn: '2026-01-04',
        sessionRevenue: '0.00',
        passRevenue: '1500.00',
        revenue: '1500.00',
      },
      {
        bucket: '2026-01-05',
        startsOn: '2026-01-05',
        endsOn: '2026-01-05',
        sessionRevenue: '25.00',
        passRevenue: '0.00',
        revenue: '25.00',
      },
    ]);
  });

  it('groups by Manila month and clips the last month to the window', () => {
    const trends = buildParkingRevenueTrends(
      [
        pass('2026-11-20', '800.00'),
        session('2026-11-30', '15.00'),
        session('2026-12-01', '40.00'),
        pass('2026-12-03', '-200.00'),
      ],
      { granularity: ParkingRevenueGranularity.MONTHLY, from: '2026-11-15', to: '2026-12-07' },
    );

    expect(trends.points).toEqual([
      {
        bucket: '2026-11',
        startsOn: '2026-11-15',
        endsOn: '2026-11-30',
        sessionRevenue: '15.00',
        passRevenue: '800.00',
        revenue: '815.00',
      },
      {
        bucket: '2026-12',
        startsOn: '2026-12-01',
        endsOn: '2026-12-07',
        sessionRevenue: '40.00',
        passRevenue: '-200.00',
        revenue: '-160.00',
      },
    ]);
    expect(trends.total).toBe('655.00');
  });

  it('returns a zero point for every bucket when nothing was collected', () => {
    const trends = buildParkingRevenueTrends([], {
      granularity: ParkingRevenueGranularity.MONTHLY,
      from: '2026-12-01',
      to: '2026-12-03',
    });

    expect(trends.points).toEqual([
      {
        bucket: '2026-12',
        startsOn: '2026-12-01',
        endsOn: '2026-12-03',
        sessionRevenue: '0.00',
        passRevenue: '0.00',
        revenue: '0.00',
      },
    ]);
    expect(trends.total).toBe('0.00');
  });
});
