import { NotFoundException } from '@nestjs/common';
import { KitEventStatus } from '@prisma/client';

import type { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { KitService } from './kit.service';

function build(options: { exists?: boolean } = {}) {
  const findFirst = jest.fn(() =>
    Promise.resolve((options.exists ?? true) ? { id: 'event-1', message: 'Rent overdue' } : null),
  );
  const findMany = jest.fn((args: { where: { status: KitEventStatus } }) => {
    void args;
    return Promise.resolve([]);
  });
  const update = jest.fn(
    (args: { data: { status: KitEventStatus; dismissedById: string | null } }) => {
      void args;
      return Promise.resolve({ id: 'event-1' });
    },
  );
  const updateMany = jest.fn(
    (args: {
      where: { id: string; status: KitEventStatus };
      data: Record<string, unknown>;
    }) => {
      void args;
      return Promise.resolve({ count: 1 });
    },
  );

  const tenantPrisma = {
    client: { kitEvent: { findFirst, findMany, update, updateMany } },
  } as unknown as TenantPrismaService;

  return { service: new KitService(tenantPrisma), findFirst, findMany, update, updateMany };
}

afterEach(() => jest.clearAllMocks());

describe('KitService.getSetAsideEvents', () => {
  it('reads only what a human waved off', async () => {
    const { service, findMany } = build();
    await service.getSetAsideEvents();
    expect(findMany.mock.calls[0][0].where.status).toBe(KitEventStatus.DISMISSED);
  });

  it('never returns something the sweep has since resolved', async () => {
    // RESOLVED means the condition cleared — the bill got paid, the lease was
    // renewed. Offering to bring one of those back would put a finding about a
    // settled account in front of the user as if it were live.
    const { service, findMany } = build();
    await service.getSetAsideEvents();
    expect(findMany.mock.calls[0][0].where.status).not.toBe(KitEventStatus.RESOLVED);
  });
});

describe('KitService.restoreEvent', () => {
  it('puts a set-aside finding back and clears who set it aside', async () => {
    const { service, updateMany } = build();
    await service.restoreEvent('event-1');
    expect(updateMany.mock.calls[0][0]).toEqual({
      where: { id: 'event-1', status: KitEventStatus.DISMISSED },
      data: { status: KitEventStatus.ACTIVE, dismissedById: null, dismissedAt: null },
    });
  });

  it('cannot reopen anything but a dismissed row', async () => {
    // The guard lives in the where clause rather than in a status check, so a
    // row the nightly sweep resolved between the page load and the click is a
    // quiet no-op instead of an error the user can do nothing about.
    const { service, updateMany } = build();
    await service.restoreEvent('event-1');
    expect(updateMany.mock.calls[0][0].where.status).toBe(KitEventStatus.DISMISSED);
  });

  it('refuses an id that is not this organization’s', async () => {
    // RLS makes a foreign id simply absent, so "not found" is the whole check.
    const { service, updateMany } = build({ exists: false });
    await expect(service.restoreEvent('event-1')).rejects.toThrow(NotFoundException);
    expect(updateMany).not.toHaveBeenCalled();
  });
});

describe('KitService.dismissEvent', () => {
  it('records who set it aside, so the row can be brought back knowingly', async () => {
    const { service, update } = build();
    await service.dismissEvent('event-1', 'user-1');
    expect(update.mock.calls[0][0].data.status).toBe(KitEventStatus.DISMISSED);
    expect(update.mock.calls[0][0].data.dismissedById).toBe('user-1');
  });

  it('refuses an unknown id rather than writing nothing quietly', async () => {
    const { service, update } = build({ exists: false });
    await expect(service.dismissEvent('event-1', 'user-1')).rejects.toThrow(NotFoundException);
    expect(update).not.toHaveBeenCalled();
  });
});
