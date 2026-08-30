import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { PrismaService } from '../database/prisma.service';
import { TENANT_WEB_REJECTION, TenantAudienceGuard } from './tenant-audience.guard';

describe('TenantAudienceGuard', () => {
  const reflector = { getAllAndOverride: jest.fn() };
  const prisma = { member: { findFirst: jest.fn() } };
  const guard = new TenantAudienceGuard(
    reflector as unknown as Reflector,
    prisma as unknown as PrismaService,
  );

  const context = {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({
      getRequest: () => ({ session: { user: { id: 'user-1' }, session: { activeOrganizationId: 'org-1' } } }),
    }),
  };

  beforeEach(() => jest.clearAllMocks());

  it('lets anonymous routes through', async () => {
    reflector.getAllAndOverride.mockReturnValue(true);

    await expect(guard.canActivate(context as never)).resolves.toBe(true);
    expect(prisma.member.findFirst).not.toHaveBeenCalled();
  });

  it('denies tenant sessions on staff endpoints', async () => {
    reflector.getAllAndOverride.mockReturnValue(undefined);
    prisma.member.findFirst.mockResolvedValue({ role: 'tenant' });

    await expect(guard.canActivate(context as never)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(guard.canActivate(context as never)).rejects.toThrow(TENANT_WEB_REJECTION);
  });

  it('allows tenant sessions when the route opts into tenant access', async () => {
    reflector.getAllAndOverride.mockImplementation((key: string) => {
      if (key === 'PUBLIC') return false;
      if (key === 'ALLOW_TENANT') return true;
      return undefined;
    });
    prisma.member.findFirst.mockResolvedValue({ role: 'tenant' });

    await expect(guard.canActivate(context as never)).resolves.toBe(true);
  });

  it('allows staff sessions on unmarked staff routes', async () => {
    reflector.getAllAndOverride.mockReturnValue(undefined);
    prisma.member.findFirst.mockResolvedValue({ role: 'member' });

    await expect(guard.canActivate(context as never)).resolves.toBe(true);
  });
});
