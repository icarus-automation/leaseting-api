import { BillType } from '@prisma/client';

import { ensureDefaultChargeItems } from './charge-item.defaults';

describe('ensureDefaultChargeItems', () => {
  it('creates Late fee as OTHER and is safe to re-run', async () => {
    const createMany = jest.fn();
    await ensureDefaultChargeItems({ chargeItem: { createMany } } as never, 'org-1');

    expect(createMany).toHaveBeenCalledWith({
      data: expect.arrayContaining([
        expect.objectContaining({ organizationId: 'org-1', name: 'Late fee', billType: BillType.OTHER }),
      ]) as unknown,
      skipDuplicates: true,
    });
  });
});
