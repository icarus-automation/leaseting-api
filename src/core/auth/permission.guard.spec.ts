import { Controller, ExecutionContext, ForbiddenException, Get, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AllowAnonymous, OrgRoles, Roles } from '@thallesp/nestjs-better-auth';

import { AccessContextService } from './access-context.service';
import { AllowAudience } from './allow-audience.decorator';
import { PermissionGuard } from './permission.guard';
import { RequirePermission } from './require-permission.decorator';

@Controller('probe')
class ProbeController {
  @Get('reports')
  @RequirePermission('reports:view_collections')
  getReports(): string {
    return 'reports';
  }

  @Get('void')
  @RequirePermission('payments:view', 'payments:void')
  voidPayment(): string {
    return 'void';
  }

  @Get('public')
  @AllowAnonymous()
  getPublic(): string {
    return 'public';
  }

  @Get('terminal')
  @AllowAudience('parking')
  getTerminal(): string {
    return 'terminal';
  }

  @Get('platform')
  @Roles(['admin'])
  getPlatform(): string {
    return 'platform';
  }

  @Get('resident-role')
  @OrgRoles(['resident'])
  getResidentRole(): string {
    return 'resident-role';
  }

  @Get('staff-role')
  @OrgRoles(['owner', 'admin'])
  getStaffRole(): string {
    return 'staff-role';
  }

  @Get('undecorated')
  getUndecorated(): string {
    return 'undecorated';
  }

  @Get('public-roles')
  @AllowAnonymous()
  @RequirePermission('roles:manage')
  getPublicRoles(): string {
    return 'public-roles';
  }
}

type ProbeHandler = Exclude<keyof ProbeController, 'constructor'>;

describe('PermissionGuard', () => {
  const prisma = { member: { findFirst: jest.fn() }, organizationRole: { findMany: jest.fn() } };
  const guard = new PermissionGuard(new Reflector(), new AccessContextService(prisma as never));

  const contextFor = (handler: ProbeHandler, activeOrganizationId: string | null = 'org-1') => {
    const request = { session: { user: { id: 'user-1' }, session: { activeOrganizationId } } };
    return {
      getHandler: () => ProbeController.prototype[handler],
      getClass: () => ProbeController,
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;
  };

  const actAs = (role: string | null) =>
    prisma.member.findFirst.mockResolvedValue(role ? { role, status: 'ACTIVE' } : null);

  beforeEach(() => jest.clearAllMocks());

  it('allows a role that holds the permission', async () => {
    actAs('member');

    await expect(guard.canActivate(contextFor('getReports'))).resolves.toBe(true);
  });

  it("denies a role without the permission, with the auth guard's 403 message", async () => {
    actAs('member');

    const denial = guard.canActivate(contextFor('voidPayment'));
    await expect(denial).rejects.toBeInstanceOf(ForbiddenException);
    await expect(denial).rejects.toThrow('Insufficient permissions');
  });

  it('requires every listed permission', async () => {
    actAs('admin');

    await expect(guard.canActivate(contextFor('voidPayment'))).resolves.toBe(true);
  });

  it('denies a staff role without an active organization', async () => {
    actAs('owner');

    await expect(guard.canActivate(contextFor('getReports', null))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('denies dedicated app roles and non-members on permission routes', async () => {
    for (const role of ['resident', 'parking_attendant', null]) {
      actAs(role);
      await expect(guard.canActivate(contextFor('getReports'))).rejects.toBeInstanceOf(ForbiddenException);
    }
  });

  it('lets public, platform and dedicated app routes through without a lookup', async () => {
    for (const handler of ['getPublic', 'getTerminal', 'getPlatform', 'getResidentRole'] as const) {
      await expect(guard.canActivate(contextFor(handler))).resolves.toBe(true);
    }
    expect(prisma.member.findFirst).not.toHaveBeenCalled();
  });

  it('denies a route without an access rule, or with only a staff role list, and logs it', async () => {
    const logError = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    actAs('owner');

    for (const handler of ['getUndecorated', 'getStaffRole'] as const) {
      await expect(guard.canActivate(contextFor(handler))).rejects.toBeInstanceOf(ForbiddenException);
      expect(logError).toHaveBeenLastCalledWith(expect.stringContaining(`ProbeController.${handler}`));
    }
    logError.mockRestore();
  });

  it('lets a permission requirement win over a public marker', async () => {
    actAs('member');

    await expect(guard.canActivate(contextFor('getPublicRoles'))).rejects.toBeInstanceOf(ForbiddenException);
  });

  describe('with a custom role', () => {
    const CUSTOM_ROLE_ID = '0b9d6c3e-2f4a-4e8b-9c1d-7a5e3f2b1c60';

    /** Custom role rows in memory, honoring the organization and role filters. */
    const actAsCustomRole = (statement: Record<string, string[]>, roleOrganizationId = 'org-1') => {
      prisma.member.findFirst.mockResolvedValue({ status: 'ACTIVE', role: CUSTOM_ROLE_ID, organizationId: 'org-1' });
      prisma.organizationRole.findMany.mockImplementation(
        ({ where }: { where: { organizationId: string; role: { in: string[] } } }) =>
          Promise.resolve(
            where.organizationId === roleOrganizationId && where.role.in.includes(CUSTOM_ROLE_ID)
              ? [{ role: CUSTOM_ROLE_ID, name: 'Collections clerk', permission: JSON.stringify(statement) }]
              : [],
          ),
      );
    };

    it("allows exactly the routes the role's codes cover", async () => {
      actAsCustomRole({ reports: ['view_collections'], payments: ['view'] });

      await expect(guard.canActivate(contextFor('getReports'))).resolves.toBe(true);
      // payments:void is missing, so the route that needs both stays shut.
      await expect(guard.canActivate(contextFor('voidPayment'))).rejects.toThrow('Insufficient permissions');
    });

    it('requires every listed permission, like a system role', async () => {
      actAsCustomRole({ payments: ['view', 'void'] });

      await expect(guard.canActivate(contextFor('voidPayment'))).resolves.toBe(true);
      await expect(guard.canActivate(contextFor('getReports'))).rejects.toBeInstanceOf(ForbiddenException);
    });

    it("grants nothing from another organization's role with the same id", async () => {
      actAsCustomRole({ reports: ['view_collections'] }, 'org-2');

      await expect(guard.canActivate(contextFor('getReports'))).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('denies a custom role without an active organization', async () => {
      actAsCustomRole({ reports: ['view_collections'] });

      await expect(guard.canActivate(contextFor('getReports', null))).rejects.toBeInstanceOf(ForbiddenException);
    });
  });
});
