import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { PrismaService } from '../database/prisma.service';
import { ALLOWED_AUDIENCES_KEY } from './allow-audience.decorator';
import { AudienceGuard } from './audience.guard';
import { AUDIENCE_REJECTION, PARKING_ATTENDANT_ROLE, TENANT_ROLE } from './organization-roles';

describe('AudienceGuard', () => {
  const reflector = { getAllAndOverride: jest.fn() };
  const prisma = { member: { findFirst: jest.fn() } };
  const guard = new AudienceGuard(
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

  /** Reflector stub: PUBLIC off, plus whatever metadata the route declares. */
  const routeMetadata = (metadata: Record<string, unknown>) =>
    reflector.getAllAndOverride.mockImplementation((key: string) =>
      key === 'PUBLIC' ? false : metadata[key],
    );

  beforeEach(() => jest.clearAllMocks());

  it('lets anonymous routes through', async () => {
    reflector.getAllAndOverride.mockReturnValue(true);

    await expect(guard.canActivate(context as never)).resolves.toBe(true);
    expect(prisma.member.findFirst).not.toHaveBeenCalled();
  });

  it('allows staff sessions on unmarked staff routes', async () => {
    routeMetadata({});
    prisma.member.findFirst.mockResolvedValue({ role: 'member' });

    await expect(guard.canActivate(context as never)).resolves.toBe(true);
  });

  it('denies tenant sessions on staff endpoints', async () => {
    routeMetadata({});
    prisma.member.findFirst.mockResolvedValue({ role: TENANT_ROLE });

    await expect(guard.canActivate(context as never)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(guard.canActivate(context as never)).rejects.toThrow(AUDIENCE_REJECTION.tenant);
  });

  it('denies parking attendant sessions on staff endpoints', async () => {
    routeMetadata({});
    prisma.member.findFirst.mockResolvedValue({ role: PARKING_ATTENDANT_ROLE });

    await expect(guard.canActivate(context as never)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(guard.canActivate(context as never)).rejects.toThrow(AUDIENCE_REJECTION.parking);
  });

  it('allows an audience the route opted into', async () => {
    routeMetadata({ [ALLOWED_AUDIENCES_KEY]: ['tenant', 'parking'] });
    prisma.member.findFirst.mockResolvedValue({ role: PARKING_ATTENDANT_ROLE });

    await expect(guard.canActivate(context as never)).resolves.toBe(true);
  });

  it('does not let one dedicated app opt-in cover another', async () => {
    routeMetadata({ [ALLOWED_AUDIENCES_KEY]: ['tenant'] });
    prisma.member.findFirst.mockResolvedValue({ role: PARKING_ATTENDANT_ROLE });

    await expect(guard.canActivate(context as never)).rejects.toThrow(AUDIENCE_REJECTION.parking);
  });

  it('allows a route that names the role in @OrgRoles', async () => {
    routeMetadata({ ORG_ROLES: ['owner', PARKING_ATTENDANT_ROLE] });
    prisma.member.findFirst.mockResolvedValue({ role: PARKING_ATTENDANT_ROLE });

    await expect(guard.canActivate(context as never)).resolves.toBe(true);
  });
});
