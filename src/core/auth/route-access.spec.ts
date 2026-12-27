import { CanActivate, Controller, ExecutionContext, ForbiddenException, Get } from '@nestjs/common';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { AuthModule, OrgRoles } from '@thallesp/nestjs-better-auth';

import { AppModule } from '../../app.module';
import { AccessContextService } from './access-context.service';
import { AccessModule } from './access.module';
import { AudienceGuard } from './audience.guard';
import { AudienceModule } from './audience.module';
import { ORGANIZATION_MEMBER_ROLES, OrganizationMemberRole, isDedicatedAppRole } from './organization-roles';
import { PermissionGuard, readRouteAccess } from './permission.guard';
import { ALL_PERMISSIONS, PERMISSION_METADATA, Permission, permissionsOf, toStatement } from './permissions';
import { PERMISSION_MATCH_KEY, REQUIRED_PERMISSIONS_KEY, RequirePermission } from './require-permission.decorator';
import type { PermissionMatch } from './require-permission.decorator';
import { ROUTE_ACCESS_BASELINE } from './route-access-baseline.fixture';
import { Route, collectControllers, collectRoutes } from './route-inventory';

// AppModule imports the Better Auth instance, its server API wrapper, and
// services that hash passwords; all pull ESM-only packages and none runs here.
jest.mock('./auth', () => ({ auth: {} }));
jest.mock('./organization-auth.service', () => ({ OrganizationAuthService: class {} }));
jest.mock('better-auth/crypto', () => ({ hashPassword: jest.fn(), verifyPassword: jest.fn() }));

/** Routes added after the baseline, with the roles that may call them. */
const EVERY_SIGNED_IN_ROLE: readonly OrganizationMemberRole[] = ORGANIZATION_MEMBER_ROLES;

const ROUTES_ADDED_AFTER_BASELINE: Record<string, readonly OrganizationMemberRole[]> = {
  'GET /access/catalog': ['owner', 'admin', 'member'],
  // Replaces DELETE /bills/:id. Cancel bills is owner and admin only; members lost deletion.
  'POST /bills/:id/cancel': ['owner', 'admin'],
  // What ending a lease leaves behind: a held deposit and unpaid bills.
  'GET /leases/:id/move-out': ['owner', 'admin', 'member'],
  // Restore what archiving hid; members already archive both.
  'POST /properties/:id/restore': ['owner', 'admin', 'member'],
  'POST /units/:id/restore': ['owner', 'admin', 'member'],
  // Delete for good, only what nothing has used: the same gate as editing rates.
  'DELETE /vehicle-types/:id/permanent': ['owner', 'admin', 'member'],
  'DELETE /rate-plans/:id/permanent': ['owner', 'admin', 'member'],
  'GET /maintenance-requests/:id/attachments/:name': ['owner', 'admin', 'member'],
  'POST /maintenance-requests/:id/cancel': ['owner', 'admin', 'member'],
  'POST /maintenance-requests/:id/reopen': ['owner', 'admin', 'member'],
  // Replying to a tenant, and noting something for staff, follow Manage work orders.
  'POST /maintenance-requests/:id/comments': ['owner', 'admin', 'member'],
  'POST /portal/maintenance-requests/:id/comments': ['owner', 'admin', 'member', 'resident'],
  // Building notices: their own permissions, which only owner and admin hold by default.
  'GET /announcements': ['owner', 'admin'],
  'POST /announcements': ['owner', 'admin'],
  'PUT /announcements/:id': ['owner', 'admin'],
  'POST /announcements/:id/publish': ['owner', 'admin'],
  'POST /announcements/:id/remove': ['owner', 'admin'],
  'GET /portal/announcements': ['owner', 'admin', 'member', 'resident'],
  'GET /portal/announcements/:id': ['owner', 'admin', 'member', 'resident'],
  'GET /portal/maintenance-requests/:id/attachments/:name': ['owner', 'admin', 'member', 'resident'],
  'POST /portal/maintenance-requests/:id/cancel': ['owner', 'admin', 'member', 'resident'],
  'POST /portal/maintenance-requests/:id/reopen': ['owner', 'admin', 'member', 'resident'],
  'GET /members': ['owner', 'admin', 'member'],
  'GET /members/:memberId/property-access': ['owner', 'admin', 'member'],
  'PUT /members/:memberId/property-access': ['owner', 'admin'],
  'GET /parking-attendants/:id/property-access': ['owner', 'admin'],
  'PUT /parking-attendants/:id/property-access': ['owner', 'admin'],
  'PUT /parking-attendants/:id/permissions': ['owner', 'admin'],
  'PATCH /members/:memberId/role': ['owner', 'admin'],
  'POST /members/:memberId/deactivate': ['owner', 'admin'],
  'POST /members/:memberId/reactivate': ['owner', 'admin'],
  // MembersService lets only the owner through; the permission gate is members:update.
  'POST /members/:memberId/transfer-ownership': ['owner', 'admin'],
  'POST /members/:memberId/resend-invite': ['owner', 'admin'],
  'POST /members/:memberId/password-reset': ['owner', 'admin'],
  // Public: the emailed token is the credential, and the person has no session yet.
  'POST /set-password': EVERY_SIGNED_IN_ROLE,
  'GET /invitations': ['owner', 'admin', 'member'],
  'POST /invitations': ['owner', 'admin'],
  'POST /invitations/:invitationId/resend': ['owner', 'admin'],
  'POST /invitations/:invitationId/revoke': ['owner', 'admin'],
  // Public: the emailed token is the credential, and the invitee has no session yet.
  'POST /invitations/preview': EVERY_SIGNED_IN_ROLE,
  'POST /invitations/accept': EVERY_SIGNED_IN_ROLE,
  // Signed in: staff add a password to their own account. App-only accounts never lack one.
  'POST /users/me/password': ['owner', 'admin', 'member'],
  'GET /audit-events': ['owner', 'admin'],
  'GET /audit-events/actors': ['owner', 'admin'],
  'GET /resident-documents/:id/file': ['owner', 'admin'],
  'PATCH /resident-documents/:id/sharing': ['owner', 'admin', 'member'],
  // The resident's own lease, office contact, shared files, and receipts.
  'GET /portal/leases': ['owner', 'admin', 'member', 'resident'],
  'GET /portal/contact': ['owner', 'admin', 'member', 'resident'],
  'GET /portal/documents': ['owner', 'admin', 'member', 'resident'],
  'GET /portal/documents/:id/file': ['owner', 'admin', 'member', 'resident'],
  'GET /portal/payments/:id/receipt': ['owner', 'admin', 'member', 'resident'],
  'GET /roles': ['owner', 'admin', 'member'],
  'GET /roles/:roleId': ['owner', 'admin', 'member'],
  'POST /roles': ['owner', 'admin'],
  'PATCH /roles/:roleId': ['owner', 'admin'],
  'POST /roles/:roleId/duplicate': ['owner', 'admin'],
  'PATCH /roles/:roleId/active': ['owner', 'admin'],
  'DELETE /roles/:roleId': ['owner', 'admin'],
  'POST /units/:unitId/ownerships': ['owner', 'admin', 'member'],
  'POST /units/:unitId/ownerships/resale': ['owner', 'admin', 'member'],
  'GET /units/:unitId/ownerships': ['owner', 'admin', 'member'],
  'PATCH /ownerships/:id': ['owner', 'admin', 'member'],
  'POST /ownerships/:ownershipId/bills': ['owner', 'admin', 'member'],
  'POST /ownerships/:ownershipId/soa': ['owner', 'admin', 'member'],
  'POST /bills/dues-run': ['owner', 'admin', 'member'],
  // Refundable deposits held per lease, and each lease's automatic late fees.
  'GET /leases/:leaseId/deposit': ['owner', 'admin', 'member'],
  'POST /leases/:leaseId/deposit/charges': ['owner', 'admin', 'member'],
  'POST /leases/:leaseId/deposit/refunds': ['owner', 'admin'],
  'POST /leases/:leaseId/deposit/applications': ['owner', 'admin'],
  'GET /residents/:residentId/deposits': ['owner', 'admin', 'member'],
  'GET /reports/deposits-held': ['owner', 'admin', 'member'],
  'GET /reports/deposit-transactions': ['owner', 'admin', 'member'],
  'PUT /leases/:id/late-fees': ['owner', 'admin', 'member'],
  'GET /portal/deposits': ['owner', 'admin', 'member', 'resident'],
  // Read-only counts for the rent and dues runs, open to whoever may start them.
  'GET /bills/rent-run/preview': ['owner', 'admin', 'member'],
  'GET /bills/dues-run/preview': ['owner', 'admin', 'member'],
  // The guard lets staff through. The service keeps sell, renew, and the plate and card
  // checks to a parking attendant or someone holding the matching permission.
  'POST /parking-passes': ['owner', 'admin', 'member', 'parking_attendant'],
  'POST /parking-passes/:id/renewals': ['owner', 'admin', 'member', 'parking_attendant'],
  'GET /parking-passes/plate-check': ['owner', 'admin', 'member', 'parking_attendant'],
  'GET /parking-passes/card-check': ['owner', 'admin', 'member', 'parking_attendant'],
  'GET /parking-passes': ['owner', 'admin', 'member'],
  'GET /parking-passes/:id': ['owner', 'admin', 'member'],
  'PATCH /parking-passes/:id/plate': ['owner', 'admin'],
  'POST /parking-passes/:id/end': ['owner', 'admin'],
  'PATCH /parking-passes/:id/auto-renew': ['owner', 'admin'],
  'POST /parking-passes/:id/bills': ['owner', 'admin'],
  // An attendant links a card only when their account was given parking_passes:administer.
  'PUT /parking-passes/:id/card': ['owner', 'admin'],
  'DELETE /parking-passes/:id/card': ['owner', 'admin'],
  'POST /parking-pass-payments/:id/refunds': ['owner', 'admin'],
  'GET /properties/:propertyId/parking-pass-prices': ['owner', 'admin', 'member'],
  'PUT /properties/:propertyId/parking-pass-prices': ['owner', 'admin', 'member'],
  // Same gate as the other parking overview reads: parking:view, not reports:view.
  'GET /parking-overview/revenue-trends': ['owner', 'admin', 'member'],
  'GET /parking-overview/peak-hours': ['owner', 'admin', 'member'],
  // The sell and renew dialogs' pickers: selling a pass is enough to load them.
  'GET /parking-passes/sell-properties': ['owner', 'admin'],
  'GET /parking-passes/sell-destinations': ['owner', 'admin'],
  'GET /reports/parking/passes': ['owner', 'admin', 'member'],
  'GET /reports/parking/pass-payments': ['owner', 'admin', 'member'],
  'GET /reports/parking/pass-bills': ['owner', 'admin', 'member'],
  // Replaced the blind confirm: verify records the counted cash, under its own permission.
  'POST /parking-overview/shifts/:id/verify': ['owner', 'admin'],
  // The open shift's destinations, for a non-cash exit: the same audience as the shift itself.
  'GET /parking/shifts/:id/payment-destinations': ['owner', 'admin', 'member', 'parking_attendant'],
  // The Kit chat @ picker: anyone who may use Kit.
  'GET /kit/residents': ['owner', 'admin', 'member'],
  // A Kit proposal card's buttons. The guard needs Kit; the service also needs the
  // permission of the proposal's action (bills:manage for a bill), which members hold.
  'POST /kit/action-proposals/:id/confirm': ['owner', 'admin', 'member'],
  'POST /kit/action-proposals/:id/cancel': ['owner', 'admin', 'member'],
  // Like every portal route: the guard lets staff through, and the portal session
  // service answers only a resident account.
  'GET /portal/parking-passes': ['owner', 'admin', 'member', 'resident'],
  'GET /portal/privacy-notice': ['owner', 'admin', 'member', 'resident'],
  'POST /portal/privacy-notice/consent': ['owner', 'admin', 'member', 'resident'],
  'POST /portal/account/check-password': ['owner', 'admin', 'member', 'resident'],
  'POST /portal/account/delete': ['owner', 'admin', 'member', 'resident'],
  'POST /residents/:id/restore': ['owner', 'admin', 'member'],
  'GET /residents/:residentId/privacy-consents': ['owner', 'admin', 'member'],
  // Reading the notice follows the organization profile; publishing a version follows editing it.
  'GET /privacy-notice': ['owner', 'admin', 'member'],
  'GET /privacy-notice/versions/:version': ['owner', 'admin', 'member'],
  'POST /privacy-notice/versions': ['owner', 'admin'],
  // Public: the notice's stable link must open without signing in.
  'GET /public/privacy-notices/:slug': EVERY_SIGNED_IN_ROLE,
  // Kit's morning brief: View morning brief, which only owner and admin hold by default.
  'GET /morning-briefs': ['owner', 'admin'],
  'POST /morning-briefs/refresh': ['owner', 'admin'],
  'POST /morning-briefs/:id/read': ['owner', 'admin'],
  // Its settings follow the organization profile: members view it, admins change it.
  'GET /morning-briefs/settings': ['owner', 'admin', 'member'],
  'PATCH /morning-briefs/settings': ['owner', 'admin'],
};

const reflector = new Reflector();
const controllers = collectControllers(AppModule);
const routes = collectRoutes(controllers);

const describeRoute = (route: Route) => `${route.key} (${route.controller.name}.${route.handlerName})`;

const undeclaredRoutes = (candidates: Route[]) =>
  candidates
    .filter((route) => readRouteAccess(reflector, route.handler, route.controller).kind === 'undeclared')
    .map(describeRoute);

interface Caller {
  /** A system role, or a custom role's id. */
  role: string | null;
  /** user.role from the Better Auth admin plugin: `admin` is the platform super admin. */
  userRole?: string;
  activeOrganizationId?: string | null;
  /** The organization's custom roles: stored Better Auth statements by role id. */
  customRoles?: Record<string, Record<string, string[]>>;
  /** Codes stored on the caller's own membership. */
  grantedPermissions?: string[];
}

/**
 * The Better Auth guard's role checks, which run before AudienceGuard. Its
 * package is ESM-only and mocked in jest, so they are restated from its source:
 * `@Roles` matches user.role, and `@OrgRoles` needs an active organization
 * whose member role is listed.
 */
function betterAuthGuardAllows(route: Route, caller: Required<Caller>): boolean {
  const targets = [route.handler, route.controller];
  if (reflector.getAllAndOverride<boolean>('PUBLIC', targets)) return true;

  const systemRoles = reflector.getAllAndOverride<string[]>('ROLES', targets);
  if (systemRoles?.length && !systemRoles.includes(caller.userRole)) return false;

  const orgRoles = reflector.getAllAndOverride<string[]>('ORG_ROLES', targets);
  if (orgRoles?.length && !(caller.activeOrganizationId && caller.role && orgRoles.includes(caller.role))) {
    return false;
  }
  return true;
}

/** Replays the global guard chain for one signed-in caller. */
async function canCall(route: Route, caller: Caller): Promise<boolean> {
  const resolved: Required<Caller> = {
    userRole: 'user',
    activeOrganizationId: 'org-1',
    customRoles: {},
    grantedPermissions: [],
    ...caller,
  };
  if (!betterAuthGuardAllows(route, resolved)) return false;

  const prisma = {
    member: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          resolved.role
            ? { role: resolved.role, status: 'ACTIVE', organizationId: 'org-1', grantedPermissions: resolved.grantedPermissions }
            : null,
        ),
    },
    organizationRole: {
      findMany: jest.fn().mockResolvedValue(
        Object.entries(resolved.customRoles).map(([role, statement]) => ({
          role,
          name: role,
          permission: JSON.stringify(statement),
        })),
      ),
    },
  };
  const request = {
    session: {
      user: { id: 'user-1', role: resolved.userRole },
      session: { activeOrganizationId: resolved.activeOrganizationId },
    },
  };
  const context = {
    getHandler: () => route.handler,
    getClass: () => route.controller,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;

  const accessContext = new AccessContextService(prisma as never);
  const guards: CanActivate[] = [
    new AudienceGuard(reflector, accessContext),
    new PermissionGuard(reflector, accessContext),
  ];
  for (const guard of guards) {
    try {
      if (!(await guard.canActivate(context))) return false;
    } catch (error) {
      if (error instanceof ForbiddenException) return false;
      throw error;
    }
  }
  return true;
}

async function rolesThatCanCall(route: Route): Promise<OrganizationMemberRole[]> {
  const allowed: OrganizationMemberRole[] = [];
  for (const role of ORGANIZATION_MEMBER_ROLES) {
    if (await canCall(route, { role })) allowed.push(role);
  }
  return allowed;
}

@Controller('probe')
class ProbeController {
  @Get('undecorated')
  getUndecorated(): string {
    return 'undecorated';
  }

  @Get('staff-role-list')
  @OrgRoles(['owner', 'admin'])
  getStaffRoleList(): string {
    return 'staff-role-list';
  }

  @Get('permission')
  @RequirePermission('reports:view_collections')
  getPermission(): string {
    return 'permission';
  }
}

describe('route coverage', () => {
  it('finds the mounted routes, each once', () => {
    const keys = routes.map((route) => route.key);

    expect(routes.length).toBeGreaterThan(100);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('gives every mounted route an access rule', () => {
    expect(undeclaredRoutes(routes)).toEqual([]);
  });

  it('flags a staff route with no permission decorator, or with only a staff role list', () => {
    expect(undeclaredRoutes(collectRoutes([ProbeController]))).toEqual([
      'GET /probe/undecorated (ProbeController.getUndecorated)',
      'GET /probe/staff-role-list (ProbeController.getStaffRoleList)',
    ]);
  });

  it('keeps @OrgRoles for dedicated app roles only', () => {
    const staffRoleLists = routes.filter((route) =>
      reflector
        .getAllAndOverride<string[] | undefined>('ORG_ROLES', [route.handler, route.controller])
        ?.some((role) => !isDedicatedAppRole(role)),
    );

    expect(staffRoleLists.map(describeRoute)).toEqual([]);
  });

  it('declares permissions on route handlers only, with catalog codes', () => {
    const onControllers = controllers.filter((controller) =>
      Reflect.hasMetadata(REQUIRED_PERMISSIONS_KEY, controller),
    );
    const unknownCodes = routes.flatMap((route) =>
      (reflector.get<Permission[] | undefined>(REQUIRED_PERMISSIONS_KEY, route.handler) ?? [])
        .filter((permission) => !ALL_PERMISSIONS.includes(permission))
        .map((permission) => `${describeRoute(route)}: ${permission}`),
    );

    expect(onControllers.map((controller) => controller.name)).toEqual([]);
    expect(unknownCodes).toEqual([]);
  });
});

describe('role parity with the @OrgRoles baseline', () => {
  const allowedByRoute = new Map<string, OrganizationMemberRole[]>();

  beforeAll(async () => {
    for (const route of routes) allowedByRoute.set(route.key, await rolesThatCanCall(route));
  });

  it('mounts every baseline route, and lists every newer one', () => {
    const mounted = routes.map((route) => route.key);
    const known = new Set([...Object.keys(ROUTE_ACCESS_BASELINE), ...Object.keys(ROUTES_ADDED_AFTER_BASELINE)]);

    // A new route: add it to ROUTES_ADDED_AFTER_BASELINE with who may call it.
    expect(mounted.filter((key) => !known.has(key))).toEqual([]);
    // A removed route: delete its line, on purpose, from the baseline.
    expect([...known].filter((key) => !mounted.includes(key))).toEqual([]);
  });

  it('lets each role call exactly the routes it could call before', () => {
    const actual = Object.fromEntries(
      Object.keys(ROUTE_ACCESS_BASELINE).map((key) => [key, allowedByRoute.get(key)]),
    );

    expect(actual).toEqual(ROUTE_ACCESS_BASELINE);
  });

  it('opens routes added since the baseline to the listed roles only', () => {
    const actual = Object.fromEntries(
      Object.keys(ROUTES_ADDED_AFTER_BASELINE).map((key) => [key, allowedByRoute.get(key)]),
    );

    expect(actual).toEqual(ROUTES_ADDED_AFTER_BASELINE);
  });

  it('denies every role on staff routes without an active organization', async () => {
    const staffRoutes = routes.filter(
      (route) => readRouteAccess(reflector, route.handler, route.controller).kind === 'permission',
    );
    const allowed: string[] = [];
    for (const route of staffRoutes) {
      for (const role of ORGANIZATION_MEMBER_ROLES) {
        if (await canCall(route, { role, activeOrganizationId: null })) allowed.push(`${role} ${route.key}`);
      }
    }

    expect(staffRoutes.length).toBeGreaterThan(100);
    expect(allowed).toEqual([]);
  });

  describe('a custom role', () => {
    const CUSTOM_ROLE_ID = '3c7e1f2a-9b4d-4a6e-8f1c-5d2b7a9e0c13';
    const holding = (permissions: readonly Permission[]): Caller => ({
      role: CUSTOM_ROLE_ID,
      customRoles: { [CUSTOM_ROLE_ID]: toStatement(permissions) },
    });

    const routesCallableBy = async (caller: Caller): Promise<string[]> => {
      const callable: string[] = [];
      for (const route of routes) if (await canCall(route, caller)) callable.push(route.key);
      return callable;
    };

    it("reaches exactly a member's routes when it holds a member's codes", async () => {
      const memberRoutes = routes.filter((route) => allowedByRoute.get(route.key)?.includes('member'));

      expect(permissionsOf('member').every((code) => PERMISSION_METADATA[code].grantable)).toBe(true);
      await expect(routesCallableBy(holding(permissionsOf('member')))).resolves.toEqual(
        memberRoutes.map((route) => route.key),
      );
    });

    it('reaches a staff route only when it holds every code the route requires', async () => {
      const codes: Permission[] = ['reports:view_aging', 'payments:view', 'payments:void', 'residents:view'];
      const expected = routes.filter((route) => {
        const access = readRouteAccess(reflector, route.handler, route.controller);
        if (access.kind === 'permission') {
          const match = reflector.get<PermissionMatch>(PERMISSION_MATCH_KEY, route.handler) ?? 'all';
          const held = (code: Permission) => codes.includes(code);
          return match === 'any' ? access.permissions.some(held) : access.permissions.every(held);
        }
        // Public, audience and platform routes: whatever any staff member without a special role gets.
        return allowedByRoute.get(route.key)?.includes('member');
      });

      expect(expected.some((route) => route.key === 'POST /payments/:id/void')).toBe(true);
      await expect(routesCallableBy(holding(codes))).resolves.toEqual(expected.map((route) => route.key));
    });

    it('opens a tenant file only with residents:view_documents, and still uploads and deletes with residents:manage', async () => {
      const route = (key: string): Route => {
        const found = routes.find((candidate) => candidate.key === key);
        if (!found) throw new Error(`missing route ${key}`);
        return found;
      };
      const file = route('GET /resident-documents/:id/file');
      const upload = route('POST /residents/:residentId/documents');
      const remove = route('DELETE /resident-documents/:id');
      const reader = holding(['residents:view_documents']);
      const manager = holding(['residents:manage']);

      expect(await canCall(file, reader)).toBe(true);
      expect(await canCall(upload, reader)).toBe(false);
      expect(await canCall(remove, reader)).toBe(false);
      expect(await canCall(file, manager)).toBe(false);
      expect(await canCall(upload, manager)).toBe(true);
      expect(await canCall(remove, manager)).toBe(true);
      expect(await canCall(file, { role: 'member' })).toBe(false);
      expect(await canCall(file, { role: 'admin' })).toBe(true);
    });

    it('lets parking-only staff read the parking overview, including revenue trends', async () => {
      const route = (key: string): Route => {
        const found = routes.find((candidate) => candidate.key === key);
        if (!found) throw new Error(`missing route ${key}`);
        return found;
      };
      const parkingOnly = holding(ALL_PERMISSIONS.filter((code) => code.startsWith('parking')));
      const overviewReads = [
        'GET /parking-overview/summary',
        'GET /parking-overview/sessions',
        'GET /parking-overview/shifts',
        'GET /parking-overview/revenue-trends',
        'GET /parking-overview/peak-hours',
      ];

      for (const key of overviewReads) {
        expect(await canCall(route(key), parkingOnly)).toBe(true);
      }
      expect(await canCall(route('GET /reports/parking/revenue'), parkingOnly)).toBe(false);
      expect(await canCall(route('GET /parking-overview/revenue-trends'), holding(['reports:view_parking']))).toBe(false);
      expect(await canCall(route('GET /parking-overview/revenue-trends'), holding(['parking:view']))).toBe(true);
      expect(await canCall(route('POST /parking-overview/sessions/:id/void'), holding(['parking:view']))).toBe(false);
    });

    it('sells a pass with parking_passes:sell alone: its lookups, prices, and the sale itself', async () => {
      const route = (key: string): Route => {
        const found = routes.find((candidate) => candidate.key === key);
        if (!found) throw new Error(`missing route ${key}`);
        return found;
      };
      const seller = holding(['parking_passes:sell']);
      const everythingElse = holding(ALL_PERMISSIONS.filter((code) => code !== 'parking_passes:sell'));
      const lookups = ['GET /parking-passes/sell-properties', 'GET /parking-passes/sell-destinations'];

      for (const key of lookups) {
        expect(await canCall(route(key), seller)).toBe(true);
        expect(await canCall(route(key), everythingElse)).toBe(false);
        expect(await canCall(route(key), { role: 'member' })).toBe(false);
      }
      expect(await canCall(route('GET /properties/:propertyId/parking-pass-prices'), seller)).toBe(true);
      expect(await canCall(route('GET /properties/:propertyId/parking-pass-prices'), holding(['parking:view']))).toBe(true);
      // The guard lets staff through; ParkingPassesService checks parking_passes:sell.
      expect(await canCall(route('POST /parking-passes'), seller)).toBe(true);

      // The full lists keep their own permissions.
      expect(await canCall(route('GET /properties'), seller)).toBe(false);
      expect(await canCall(route('GET /payment-destinations'), seller)).toBe(false);
      expect(await canCall(route('GET /properties'), holding(['properties:view']))).toBe(true);
      expect(await canCall(route('GET /payment-destinations'), holding(['payments:view']))).toBe(true);
    });

    it('verifies shift cash with parking_shifts:verify alone, and with nothing else', async () => {
      const verify = routes.find((candidate) => candidate.key === 'POST /parking-overview/shifts/:id/verify');
      if (!verify) throw new Error('missing route POST /parking-overview/shifts/:id/verify');

      expect(await canCall(verify, holding(['parking_shifts:verify']))).toBe(true);
      expect(await canCall(verify, holding(ALL_PERMISSIONS.filter((code) => code !== 'parking_shifts:verify')))).toBe(false);
      expect(await canCall(verify, { role: 'member' })).toBe(false);
      expect(await canCall(verify, { role: 'admin' })).toBe(true);
    });

    it('reads parking reports with reports:view_parking alone, and no leasing or financial report', async () => {
      const parkingReports = holding(['reports:view_parking']);
      const reportRoutes = routes.filter((candidate) => candidate.key.startsWith('GET /reports/'));
      const callable: string[] = [];
      for (const candidate of reportRoutes) if (await canCall(candidate, parkingReports)) callable.push(candidate.key);

      expect(callable.sort()).toEqual([
        'GET /reports/parking/pass-bills',
        'GET /reports/parking/pass-payments',
        'GET /reports/parking/passes',
        'GET /reports/parking/revenue',
        'GET /reports/parking/shift-cash',
        'GET /reports/parking/voids',
      ]);
    });

    it('gives each report route exactly one report code', () => {
      const reportRoutes = routes.filter((candidate) => candidate.key.startsWith('GET /reports/'));
      const codes = Object.fromEntries(
        reportRoutes.map((candidate) => [
          candidate.key,
          reflector.get<Permission[] | undefined>(REQUIRED_PERMISSIONS_KEY, candidate.handler),
        ]),
      );

      expect(codes).toEqual({
        'GET /reports/collections': ['reports:view_collections'],
        'GET /reports/aging': ['reports:view_aging'],
        'GET /reports/ar-aging/summary': ['reports:view_aging'],
        'GET /reports/ar-aging/detail': ['reports:view_aging'],
        'GET /reports/occupancy': ['reports:view_occupancy'],
        'GET /reports/delinquency': ['reports:view_delinquency'],
        'GET /reports/revenue-by-resident': ['reports:view_revenue'],
        'GET /reports/deposits-held': ['reports:view_deposits'],
        'GET /reports/deposit-transactions': ['reports:view_deposits'],
        'GET /reports/parking/revenue': ['reports:view_parking'],
        'GET /reports/parking/shift-cash': ['reports:view_parking'],
        'GET /reports/parking/voids': ['reports:view_parking'],
        'GET /reports/parking/passes': ['reports:view_parking'],
        'GET /reports/parking/pass-payments': ['reports:view_parking'],
        'GET /reports/parking/pass-bills': ['reports:view_parking'],
      });
    });

    it('splits settings and parking setup by what each code edits', async () => {
      const permissionWrites = routes.filter(
        (candidate) =>
          !candidate.key.startsWith('GET ') &&
          readRouteAccess(reflector, candidate.handler, candidate.controller).kind === 'permission',
      );
      const callableOf = async (codes: Permission[]) => {
        const callable: string[] = [];
        for (const candidate of permissionWrites) {
          if (await canCall(candidate, holding(codes))) callable.push(candidate.key);
        }
        return callable.sort();
      };

      await expect(callableOf(['property_types:manage'])).resolves.toEqual([
        'DELETE /property-types/:id',
        'PATCH /property-types/:id',
        'POST /property-types',
        'POST /property-types/:id/restore',
      ]);
      await expect(callableOf(['billing_setup:manage'])).resolves.toEqual([
        'DELETE /charge-items/:id',
        'PATCH /charge-items/:id',
        'PATCH /late-fee-rule',
        'POST /charge-items',
        'POST /charge-items/:id/restore',
      ]);
      await expect(callableOf(['parking_terminals:manage'])).resolves.toEqual([
        'DELETE /parking-terminals/:id',
        'PATCH /parking-terminals/:id',
        'POST /parking-terminals',
      ]);
      await expect(callableOf(['parking_rates:manage'])).resolves.toEqual(
        expect.arrayContaining([
          'PATCH /parking-rules',
          'PUT /properties/:propertyId/parking-pass-prices',
          'POST /rate-plans',
          'POST /vehicle-types',
        ]),
      );
      await expect(callableOf(['parking_rates:manage'])).resolves.not.toContain('POST /parking-terminals');
    });

    it('reaches no staff route when its role row is missing', async () => {
      const staffRouteKeys = new Set(
        routes
          .filter((route) => readRouteAccess(reflector, route.handler, route.controller).kind === 'permission')
          .map((route) => route.key),
      );

      const callable = await routesCallableBy({ role: CUSTOM_ROLE_ID });
      expect(callable.filter((key) => staffRouteKeys.has(key))).toEqual([]);
    });
  });

  describe('an attendant given parking_passes:administer', () => {
    const routesCallableBy = async (caller: Caller): Promise<string[]> => {
      const callable: string[] = [];
      for (const route of routes) if (await canCall(route, caller)) callable.push(route.key);
      return callable;
    };
    const attendantRoutes = () =>
      routes
        .filter((route) => allowedByRoute.get(route.key)?.includes('parking_attendant'))
        .map((route) => route.key);

    it('links a card, and reaches no other route that code opens for staff', async () => {
      const callable = await routesCallableBy({
        role: 'parking_attendant',
        grantedPermissions: ['parking_passes:administer'],
      });

      expect(callable.filter((key) => !attendantRoutes().includes(key))).toEqual(['PUT /parking-passes/:id/card']);
    });

    it('gains nothing from a code attendants are never given', async () => {
      await expect(
        routesCallableBy({ role: 'parking_attendant', grantedPermissions: ['parking_attendants:manage', 'parking:void'] }),
      ).resolves.toEqual(attendantRoutes());
    });

    it('means nothing on any other role', async () => {
      for (const role of ['member', 'resident'] as const) {
        const own = routes.filter((route) => allowedByRoute.get(route.key)?.includes(role)).map((route) => route.key);

        await expect(
          routesCallableBy({ role, grantedPermissions: ['parking_passes:administer'] }),
        ).resolves.toEqual(own);
      }
    });
  });

  it('keeps the internal provisioning routes for the platform super admin', async () => {
    const internalRoutes = routes.filter((route) => route.key.includes(' /internal/'));

    expect(internalRoutes.length).toBeGreaterThan(0);
    for (const route of internalRoutes) {
      await expect(canCall(route, { role: null, userRole: 'admin', activeOrganizationId: null })).resolves.toBe(
        true,
      );
      await expect(canCall(route, { role: 'owner' })).resolves.toBe(false);
    }
  });
});

describe('global guard order', () => {
  /** Modules in the order Nest registers them, which is the order global guards run in. */
  function moduleRegistrationOrder(root: unknown): unknown[] {
    const order: unknown[] = [];
    const visit = (entry: unknown): void => {
      const dynamic = entry as { module?: unknown; imports?: unknown[] };
      const moduleRef = dynamic.module ?? entry;
      if (order.includes(moduleRef)) return;
      order.push(moduleRef);
      const imports = (Reflect.getMetadata('imports', moduleRef as object) as unknown[] | undefined) ?? [];
      [...imports, ...(dynamic.imports ?? [])].forEach(visit);
    };
    visit(root);
    return order;
  }

  it('runs PermissionGuard after the Better Auth guard and AudienceGuard', () => {
    const order = moduleRegistrationOrder(AppModule);
    const [auth, audience, access] = [AuthModule, AudienceModule, AccessModule].map((module) =>
      order.indexOf(module),
    );

    expect(auth).toBeGreaterThan(-1);
    expect(audience).toBeGreaterThan(auth);
    expect(access).toBeGreaterThan(audience);
  });

  it('registers PermissionGuard through AccessModule', () => {
    expect(Reflect.getMetadata('providers', AccessModule)).toContainEqual({
      provide: APP_GUARD,
      useClass: PermissionGuard,
    });
  });
});
