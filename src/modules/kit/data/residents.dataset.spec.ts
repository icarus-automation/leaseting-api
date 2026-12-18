import { residentStatus } from './residents.dataset';

describe('residentStatus', () => {
  const TODAY = new Date('2026-12-18T00:00:00.000Z');
  const NEXT_YEAR = new Date('2027-09-19T00:00:00.000Z');
  const LAST_MONTH = new Date('2026-11-30T00:00:00.000Z');

  it('reads a lease ended early as terminated, though its contract runs on', () => {
    expect(residentStatus(false, { endDate: NEXT_YEAR, terminatedAt: TODAY }, TODAY)).toBe('Lease terminated');
  });

  it('tells a current lease from one that ran out', () => {
    expect(residentStatus(false, { endDate: NEXT_YEAR, terminatedAt: null }, TODAY)).toBe('Active');
    expect(residentStatus(false, { endDate: LAST_MONTH, terminatedAt: null }, TODAY)).toBe('Lease ended');
  });

  it('puts archived before any lease, and says when there is none', () => {
    expect(residentStatus(true, { endDate: NEXT_YEAR, terminatedAt: null }, TODAY)).toBe('Archived');
    expect(residentStatus(false, null, TODAY)).toBe('No lease');
  });
});
