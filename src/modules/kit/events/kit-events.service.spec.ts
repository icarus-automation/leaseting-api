import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { KitEventStatus } from '@prisma/client';

import type { TenantPrismaService } from '../../../core/database/tenant-prisma.service';
import { KitService } from './kit-events.service';
import { limitedTo, propertyScopeServiceFor } from '../../../core/auth/property-scope.fixture';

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

  return { service: new KitService(tenantPrisma, propertyScopeServiceFor()), findFirst, findMany, update, updateMany };
}

afterEach(() => jest.clearAllMocks());

describe('KitService with property limits', () => {
  const limitedBuild = (visible: number) => {
    const findMany = jest.fn((args: { where: unknown }) => {
      void args;
      return Promise.resolve([]);
    });
    const findFirst = jest.fn().mockResolvedValue({ id: 'event-1' });
    const count = jest.fn().mockResolvedValue(visible);
    const update = jest.fn().mockResolvedValue({ id: 'event-1' });
    const propertyFindMany = jest.fn().mockResolvedValue([{ id: 'property-b' }]);
    const tenantPrisma = {
      client: { kitEvent: { findFirst, findMany, count, update }, property: { findMany: propertyFindMany } },
    } as unknown as TenantPrismaService;
    return {
      service: new KitService(tenantPrisma, propertyScopeServiceFor(limitedTo('property-a'))),
      findMany,
      update,
    };
  };

  it('lists only events whose properties are all within the limits', async () => {
    const { service, findMany } = limitedBuild(1);

    await service.getActiveEvents();

    expect(findMany.mock.calls[0][0].where).toEqual(
      limitedTo('property-a').kitEventWhere({ status: KitEventStatus.ACTIVE }, ['property-b']),
    );
  });

  it('refuses to set aside an event about another property', async () => {
    const { service, update } = limitedBuild(0);

    await expect(service.dismissEvent('event-1', 'user-1')).rejects.toThrow(ForbiddenException);
    expect(update).not.toHaveBeenCalled();
  });
});

describe('KitService.getSetAsideEvents', () => {
  it('reads only what a human waved off', async () => {
    const { service, findMany } = build();
    await service.getSetAsideEvents();
    expect(findMany.mock.calls[0][0].where.status).toBe(KitEventStatus.DISMISSED);
  });

  it('never returns something the sweep has since resolved', async () => {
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
    const { service, updateMany } = build();
    await service.restoreEvent('event-1');
    expect(updateMany.mock.calls[0][0].where.status).toBe(KitEventStatus.DISMISSED);
  });

  it('refuses an id that is not this organization’s', async () => {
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
