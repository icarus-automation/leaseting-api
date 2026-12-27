import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { AccessContextService } from './access-context.service';
import { ALLOWED_AUDIENCES_KEY } from './allow-audience.decorator';
import { AudienceGuard } from './audience.guard';
import { AUDIENCE_REJECTION, PARKING_ATTENDANT_ROLE, RESIDENT_ROLE } from './organization-roles';

describe('AudienceGuard', () => {
  const reflector = { getAllAndOverride: jest.fn() };
  const accessContext = { membershipOf: jest.fn() };
  const guard = new AudienceGuard(
    reflector as unknown as Reflector,
    accessContext as unknown as AccessContextService,
  );

  const context = {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({
      getRequest: () => ({ session: { user: { id: 'user-1' }, session: { activeOrganizationId: 'org-1' } } }),
    }),
  };

  const routeMetadata = (metadata: Record<string, unknown>) =>
    reflector.getAllAndOverride.mockImplementation((key: string) =>
      key === 'PUBLIC' ? false : metadata[key],
    );

  beforeEach(() => jest.clearAllMocks());

  it('lets anonymous routes through', async () => {
    reflector.getAllAndOverride.mockReturnValue(true);

    await expect(guard.canActivate(context as never)).resolves.toBe(true);
    expect(accessContext.membershipOf).not.toHaveBeenCalled();
  });

  it('allows staff sessions on unmarked staff routes', async () => {
    routeMetadata({});
    accessContext.membershipOf.mockResolvedValue({ role: 'member' });

    await expect(guard.canActivate(context as never)).resolves.toBe(true);
  });

  it('denies tenant sessions on staff endpoints', async () => {
    routeMetadata({});
    accessContext.membershipOf.mockResolvedValue({ role: RESIDENT_ROLE });

    await expect(guard.canActivate(context as never)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(guard.canActivate(context as never)).rejects.toThrow(AUDIENCE_REJECTION.resident);
  });

  it('denies a deactivated tenant too, rather than reading them as staff', async () => {
    routeMetadata({});
    accessContext.membershipOf.mockResolvedValue({ role: RESIDENT_ROLE, status: 'DEACTIVATED' });

    await expect(guard.canActivate(context as never)).rejects.toThrow(AUDIENCE_REJECTION.resident);
  });

  it('denies parking attendant sessions on staff endpoints', async () => {
    routeMetadata({});
    accessContext.membershipOf.mockResolvedValue({ role: PARKING_ATTENDANT_ROLE });

    await expect(guard.canActivate(context as never)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(guard.canActivate(context as never)).rejects.toThrow(AUDIENCE_REJECTION.parking);
  });

  it('allows an audience the route opted into', async () => {
    routeMetadata({ [ALLOWED_AUDIENCES_KEY]: ['resident', 'parking'] });
    accessContext.membershipOf.mockResolvedValue({ role: PARKING_ATTENDANT_ROLE });

    await expect(guard.canActivate(context as never)).resolves.toBe(true);
  });

  it('does not let one dedicated app opt-in cover another', async () => {
    routeMetadata({ [ALLOWED_AUDIENCES_KEY]: ['resident'] });
    accessContext.membershipOf.mockResolvedValue({ role: PARKING_ATTENDANT_ROLE });

    await expect(guard.canActivate(context as never)).rejects.toThrow(AUDIENCE_REJECTION.parking);
  });

  it('allows a route that names the role in @OrgRoles', async () => {
    routeMetadata({ ORG_ROLES: ['owner', PARKING_ATTENDANT_ROLE] });
    accessContext.membershipOf.mockResolvedValue({ role: PARKING_ATTENDANT_ROLE });

    await expect(guard.canActivate(context as never)).resolves.toBe(true);
  });
});
