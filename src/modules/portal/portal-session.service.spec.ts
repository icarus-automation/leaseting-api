import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { ResidentAccountStatus } from '@prisma/client';

import { STAFF_MOBILE_REJECTION } from '../../core/auth/organization-roles';
import { PrismaService } from '../../core/database/prisma.service';
import { PortalSessionService } from './portal-session.service';

jest.mock('../../core/database/tenant-context', () => ({
  withTenantContext: () => ({
    residentAccount: { findUnique: (args: unknown) => mockFindUnique(args) as Promise<unknown> },
  }),
}));

const mockFindUnique = jest.fn();

describe('PortalSessionService', () => {
  const prisma = { member: { findFirst: jest.fn() } };
  const request = { session: { user: { id: 'user-1' }, session: { activeOrganizationId: 'org-1' } } };
  const service = new PortalSessionService(
    request as never,
    prisma as unknown as PrismaService,
  );

  beforeEach(() => jest.clearAllMocks());

  it('rejects staff accounts from Residence Care', async () => {
    prisma.member.findFirst.mockResolvedValue(null);

    await expect(service.requireAccount()).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.requireAccount()).rejects.toThrow(STAFF_MOBILE_REJECTION);
  });

  it('turns away a session with no signed-in user', async () => {
    const signedOut = new PortalSessionService({ session: null } as never, prisma as unknown as PrismaService);

    await expect(signedOut.requireAccount()).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('turns away a user whose resident account was deleted', async () => {
    prisma.member.findFirst.mockResolvedValue({ organizationId: 'org-1', role: 'resident' });
    mockFindUnique.mockResolvedValue(null);

    await expect(service.requireAccount()).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('lets an active resident through without a password-change gate', async () => {
    prisma.member.findFirst.mockResolvedValue({ organizationId: 'org-1', role: 'resident' });
    mockFindUnique.mockResolvedValue({
      residentId: 'resident-1',
      organizationId: 'org-1',
      status: ResidentAccountStatus.ACTIVE,
      resident: { firstName: 'Ada', lastName: 'Lovelace', isArchived: false },
      user: { email: 'ada@example.com' },
    });

    await expect(service.requireAccount()).resolves.toMatchObject({
      residentId: 'resident-1',
      email: 'ada@example.com',
    });
  });
});
