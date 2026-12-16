import { ForbiddenException, RequestMethod } from '@nestjs/common';
import { AuditAction, AuditTargetType, Prisma } from '@prisma/client';

import { PROPERTY_SCOPE_ERROR_CODES } from '../../core/auth/property-scope';
import { limitedTo } from '../../core/auth/property-scope.fixture';
import { collectRoutes } from '../../core/auth/route-inventory';
import { auditTermWhere } from './audit-search';
import { AuditEventsController } from './audit-events.controller';
import { AuditEventsService } from './audit-events.service';

describe('AuditEventsService', () => {
  const client = {
    auditEvent: { findMany: jest.fn(), count: jest.fn() },
    $executeRaw: jest.fn(() => 'set-config'),
    $queryRaw: jest.fn<{ id: string }[], [Prisma.Sql]>(() => []),
    $transaction: jest.fn((batch: unknown[]) => Promise.resolve(batch)),
  };
  const service = new AuditEventsService({ organizationId: 'org-1', client } as never);

  beforeEach(() => {
    jest.clearAllMocks();
    client.auditEvent.findMany.mockResolvedValue([]);
    client.auditEvent.count.mockResolvedValue(0);
    client.$queryRaw.mockReturnValue([]);
  });

  it("writes the event with the change's own transaction client", async () => {
    const tx = { auditEvent: { create: jest.fn() } };

    await service.record(tx as never, {
      organizationId: 'org-1',
      action: AuditAction.MEMBER_ROLE_CHANGED,
      actor: { id: 'user-1', name: 'Olive Owner', email: 'olive@example.com' },
      target: { type: AuditTargetType.MEMBER, id: 'member-1', label: 'Mia <mia@example.com>' },
      before: { role: 'member' },
      after: { role: 'admin' },
    });

    expect(tx.auditEvent.create).toHaveBeenCalledWith({
      data: {
        organizationId: 'org-1',
        action: 'MEMBER_ROLE_CHANGED',
        actorUserId: 'user-1',
        actorName: 'Olive Owner',
        actorEmail: 'olive@example.com',
        targetType: 'MEMBER',
        targetId: 'member-1',
        targetLabel: 'Mia <mia@example.com>',
        propertyId: null,
        before: { role: 'member' },
        after: { role: 'admin' },
      },
    });
  });

  it('writes the property the target belongs to', async () => {
    const tx = {
      auditEvent: { create: jest.fn<Promise<void>, [{ data: Record<string, unknown> }]>(() => Promise.resolve()) },
    };

    await service.record(tx as never, {
      organizationId: 'org-1',
      action: AuditAction.LEASE_CREATED,
      actor: { id: 'user-1', name: 'Olive Owner', email: 'olive@example.com' },
      target: { type: AuditTargetType.LEASE, id: 'lease-1', label: 'Unit 4B' },
      propertyId: 'property-1',
      after: { status: 'Active' },
    });

    expect(tx.auditEvent.create.mock.calls[0][0].data).toMatchObject({ propertyId: 'property-1' });
  });

  it('stores a missing before or after as SQL NULL', async () => {
    const tx = { auditEvent: { create: jest.fn<Promise<void>, [{ data: Record<string, unknown> }]>(() => Promise.resolve()) } };

    await service.record(tx as never, {
      organizationId: 'org-1',
      action: AuditAction.INVITATION_CREATED,
      actor: null,
      target: { type: AuditTargetType.INVITATION, id: 'inv-1' },
    });

    expect(tx.auditEvent.create.mock.calls[0][0].data).toMatchObject({
      actorUserId: null,
      before: Prisma.DbNull,
      after: Prisma.DbNull,
    });
  });

  it('pages the organization’s events, newest first', async () => {
    client.auditEvent.count.mockResolvedValue(45);

    await expect(service.getAuditEvents({ page: 3, limit: 20 })).resolves.toMatchObject({
      meta: { total: 45, page: 3, limit: 20, lastPage: 3 },
    });
    expect(client.auditEvent.findMany).toHaveBeenCalledWith({
      where: { organizationId: 'org-1' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: 40,
      take: 20,
    });
  });

  it('filters by actor, action and Manila days', async () => {
    await service.getAuditEvents({
      page: 1,
      limit: 10,
      actorId: 'user-1',
      action: AuditAction.MEMBER_DEACTIVATED,
      from: '2026-10-01',
      to: '2026-10-31',
    });

    expect(client.auditEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          organizationId: 'org-1',
          actorUserId: 'user-1',
          action: 'MEMBER_DEACTIVATED',
          // Manila midnight is 16:00 UTC the day before.
          createdAt: { gte: new Date('2026-09-30T16:00:00.000Z'), lt: new Date('2026-10-31T16:00:00.000Z') },
        },
      }),
    );
  });

  it('refuses a date range that ends before it starts', async () => {
    await expect(service.getAuditEvents({ page: 1, limit: 10, from: '2026-10-31', to: '2026-10-01' })).rejects.toThrow(
      'The start date must be on or before the end date.',
    );
  });

  it('maps rows to actor and target objects', async () => {
    const createdAt = new Date('2026-10-30T01:00:00.000Z');
    client.auditEvent.findMany.mockResolvedValue([
      {
        id: 'event-1',
        organizationId: 'org-1',
        action: 'INVITATION_REVOKED',
        actorUserId: 'user-1',
        actorName: 'Olive Owner',
        actorEmail: 'olive@example.com',
        targetType: 'INVITATION',
        targetId: 'inv-1',
        targetLabel: 'x@example.com',
        propertyId: null,
        before: { status: 'pending' },
        after: { status: 'canceled' },
        createdAt,
      },
    ]);
    client.auditEvent.count.mockResolvedValue(1);

    const { data } = await service.getAuditEvents({ page: 1, limit: 10 });

    expect(data).toEqual([
      {
        id: 'event-1',
        action: 'INVITATION_REVOKED',
        area: 'team',
        propertyId: null,
        actor: { id: 'user-1', name: 'Olive Owner', email: 'olive@example.com' },
        target: { type: 'INVITATION', id: 'inv-1', label: 'x@example.com' },
        before: { status: 'pending' },
        after: { status: 'canceled' },
        createdAt,
      },
    ]);
  });

  describe('property names', () => {
    const accessChange = {
      id: 'event-2',
      organizationId: 'org-1',
      action: 'MEMBER_PROPERTY_ACCESS_CHANGED',
      actorUserId: 'user-1',
      actorName: 'Olive Owner',
      actorEmail: 'olive@example.com',
      targetType: 'MEMBER',
      targetId: 'member-2',
      targetLabel: 'Ben <ben@example.com>',
      propertyId: null,
      before: { propertyIds: ['p-harbor'], propertyNames: ['Harbor View'] },
      after: { propertyIds: ['p-harbor', 'p-brickstone'], propertyNames: ['Harbor View', 'Brickstone'] },
      createdAt: new Date('2026-10-30T01:00:00.000Z'),
    };

    beforeEach(() => {
      client.auditEvent.findMany.mockResolvedValue([accessChange]);
      client.auditEvent.count.mockResolvedValue(1);
    });

    it('hides the names of properties outside a limited viewer’s limits, keeping every id', async () => {
      const { data } = await service.getAuditEvents({ page: 1, limit: 10 }, limitedTo('p-harbor'));

      expect(data[0].before).toEqual({ propertyIds: ['p-harbor'], propertyNames: ['Harbor View'] });
      expect(data[0].after).toEqual({ propertyIds: ['p-harbor', 'p-brickstone'], propertyNames: ['Harbor View', null] });
    });

    it('shows every name to a viewer without limits', async () => {
      const { data } = await service.getAuditEvents({ page: 1, limit: 10 });

      expect(data[0].after).toEqual(accessChange.after);
    });
  });

  describe('filters', () => {
    it('narrows to one area', async () => {
      await service.getAuditEvents({ page: 1, limit: 10, area: 'parking' });

      expect(client.auditEvent.findMany).toHaveBeenCalledWith({
        where: {
          organizationId: 'org-1',
          action: {
            in: [
              'PARKING_PASS_PLATE_CHANGED',
              'PARKING_PASS_ENDED',
              'PARKING_PASS_REFUNDED',
              'PARKING_PASS_CARD_LINKED',
              'PARKING_PASS_CARD_UNLINKED',
              'PARKING_RATE_OVERRIDDEN',
              'PARKING_SHIFT_VERIFIED',
            ],
          },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: 0,
        take: 10,
      });
    });

    it('narrows to a property and a target name', async () => {
      await service.getAuditEvents({
        page: 1,
        limit: 10,
        propertyId: 'p-harbor',
        q: '  Harbor  ',
      });

      expect(client.auditEvent.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            organizationId: 'org-1',
            propertyId: 'p-harbor',
            AND: [{ AND: [auditTermWhere('harbor', [])] }],
          },
        }),
      );
    });

    it('matches a rate word against the action, the target type, and the snapshot', async () => {
      await service.getAuditEvents({ page: 1, limit: 10, q: 'hourly rate' });

      expect(client.auditEvent.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            organizationId: 'org-1',
            AND: [{ AND: [auditTermWhere('hourly', []), auditTermWhere('rate', [])] }],
          },
        }),
      );
    });

    it('searches the snapshots in SQL inside the organization, and matches the ids it finds', async () => {
      client.$queryRaw.mockImplementation((sql) =>
        sql.values.includes('%hourly%') ? [{ id: 'event-9' }, { id: 'event-4' }] : [],
      );

      await service.getAuditEvents({ page: 1, limit: 20, area: 'settings', q: 'hourly rates' });

      const [batch] = client.$transaction.mock.calls[0];
      expect(batch).toHaveLength(3);
      expect(client.$executeRaw.mock.calls[0]).toEqual([
        expect.arrayContaining([expect.stringContaining("set_config('app.current_org_id'")]),
        'org-1',
      ]);
      expect(client.$queryRaw.mock.calls.map(([sql]) => sql.values.slice(0, 2))).toEqual([
        ['org-1', '%hourly%'],
        ['org-1', '%rate%'],
      ]);
      const rateActions: unknown = expect.arrayContaining([AuditAction.RATE_PLAN_EDITED]);
      expect(client.auditEvent.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            organizationId: 'org-1',
            action: { in: rateActions },
            AND: [{ AND: [auditTermWhere('hourly', ['event-9', 'event-4']), auditTermWhere('rates', [])] }],
          },
        }),
      );
    });

    it('skips the snapshot query for short words and actor-only searches', async () => {
      await service.getAuditEvents({ page: 1, limit: 10, q: 'car' });
      await service.getAuditEvents({ page: 1, limit: 10, actor: 'maria santos' });

      expect(client.$transaction).not.toHaveBeenCalled();
      const anyId: unknown = expect.anything();
      const withoutIdFilter: unknown = expect.not.objectContaining({ id: anyId });
      expect(client.auditEvent.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: withoutIdFilter }));
    });

    it('finds whoever made the change by name or email', async () => {
      await service.getAuditEvents({ page: 1, limit: 10, actor: 'maria' });

      expect(client.auditEvent.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            organizationId: 'org-1',
            AND: [
              {
                AND: [
                  {
                    OR: [
                      { actorName: { contains: 'maria', mode: 'insensitive' } },
                      { actorEmail: { contains: 'maria', mode: 'insensitive' } },
                    ],
                  },
                ],
              },
            ],
          },
        }),
      );
    });

    it('returns an empty page when the action is outside the area', async () => {
      const page = await service.getAuditEvents({
        page: 2,
        limit: 10,
        area: 'parking',
        action: AuditAction.MEMBER_ROLE_CHANGED,
      });

      expect(page).toEqual({ data: [], meta: { total: 0, page: 2, limit: 10, lastPage: 1 } });
      expect(client.auditEvent.findMany).not.toHaveBeenCalled();
    });

    it('keeps a matching action when an area is also set', async () => {
      await service.getAuditEvents({
        page: 1,
        limit: 10,
        area: 'team',
        action: AuditAction.MEMBER_ROLE_CHANGED,
      });

      expect(client.auditEvent.findMany).toHaveBeenCalledWith({
        where: { organizationId: 'org-1', action: 'MEMBER_ROLE_CHANGED' },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: 0,
        take: 10,
      });
    });

    it('leaves out another property’s events and keeps null propertyId plus the viewer’s property', async () => {
      await service.getAuditEvents({ page: 1, limit: 10 }, limitedTo('p-harbor'));

      expect(client.auditEvent.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            organizationId: 'org-1',
            OR: [{ propertyId: null }, { propertyId: { in: ['p-harbor'] } }],
          },
        }),
      );
    });

    it('refuses a property filter outside the viewer’s limits', async () => {
      const denial = service.getAuditEvents({ page: 1, limit: 10, propertyId: 'p-brickstone' }, limitedTo('p-harbor'));

      await expect(denial).rejects.toBeInstanceOf(ForbiddenException);
      await expect(denial).rejects.toMatchObject({
        response: { code: PROPERTY_SCOPE_ERROR_CODES.accessDenied },
      });
      expect(client.auditEvent.findMany).not.toHaveBeenCalled();
    });
  });

  it('lists the people on events the viewer can see', async () => {
    client.auditEvent.findMany.mockResolvedValue([
      { actorUserId: 'user-1', actorName: 'Olive Owner', actorEmail: 'olive@example.com' },
      { actorUserId: null, actorName: null, actorEmail: null },
    ]);

    await expect(service.listActors(limitedTo('p-harbor'))).resolves.toEqual([
      { id: 'user-1', name: 'Olive Owner', email: 'olive@example.com' },
    ]);
    expect(client.auditEvent.findMany).toHaveBeenCalledWith({
      where: {
        organizationId: 'org-1',
        actorUserId: { not: null },
        OR: [{ propertyId: null }, { propertyId: { in: ['p-harbor'] } }],
      },
      distinct: ['actorUserId'],
      select: { actorUserId: true, actorName: true, actorEmail: true },
      orderBy: { actorName: 'asc' },
    });
  });
});

describe('AuditEventsController', () => {
  it('only reads: no route edits or deletes an event', () => {
    const routes = collectRoutes([AuditEventsController]);

    expect(routes.map((route) => route.key)).toEqual([
      `${RequestMethod[RequestMethod.GET]} /audit-events/actors`,
      `${RequestMethod[RequestMethod.GET]} /audit-events`,
    ]);
  });
});
