import { planResale, TransferBeforeStartError } from './resale-plan.util';

describe('planResale', () => {
  const start = new Date('2024-06-01T00:00:00.000Z');
  const transfer = new Date('2026-11-02T00:00:00.000Z');

  it('sets the closed end date and the new start date to the transfer date', () => {
    const plan = planResale({ id: 'own-1', startDate: start }, transfer, 'resident-2');

    expect(plan.close).toEqual({ id: 'own-1', endDate: transfer });
    expect(plan.open).toEqual({ residentId: 'resident-2', startDate: transfer });
    expect(plan.close.endDate).toBe(plan.open.startDate);
  });

  it('fails with a 400-class error when the transfer date is before the open start', () => {
    expect(() => planResale({ id: 'own-1', startDate: transfer }, start, 'resident-2')).toThrow(
      TransferBeforeStartError,
    );
  });
});
