import { AccessContextService } from './access-context.service';
import { ALL_PERMISSIONS } from './permissions';
import { PropertyScope } from './property-scope';

describe('AccessContextService', () => {
  const prisma = { member: { findFirst: jest.fn() }, organizationRole: { findMany: jest.fn() } };
  const service = new AccessContextService(prisma as never);

  const requestFor = (activeOrganizationId?: string) => ({
    session: { user: { id: 'user-1' }, session: { activeOrganizationId } },
  });

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.organizationRole.findMany.mockResolvedValue([]);
  });

  it('reads the role in the active organization and the permissions it grants', async () => {
    prisma.member.findFirst.mockResolvedValue({ status: 'ACTIVE', role: 'admin', organizationId: 'org-1' });

    await expect(service.resolve(requestFor('org-1') as never)).resolves.toEqual({
      organizationId: 'org-1',
      role: 'admin',
      roleName: 'Admin',
      audience: 'staff',
      permissions: ALL_PERMISSIONS,
      propertyScope: PropertyScope.ALL,
    });
    expect(prisma.member.findFirst).toHaveBeenCalledWith({
      where: { userId: 'user-1', organizationId: 'org-1' },
      select: { role: true, status: true, organizationId: true, propertyIds: true, grantedPermissions: true },
    });
    // A system role needs no custom role lookup.
    expect(prisma.organizationRole.findMany).not.toHaveBeenCalled();
  });

  describe('a custom role', () => {
    const LEASING_AGENT_ID = '6f1c2a9e-4b7d-4c1e-9a3f-2d8b5e7c1a40';
    const leasingAgent = {
      role: LEASING_AGENT_ID,
      name: 'Leasing agent',
      description: null,
      isActive: true,
      permission: JSON.stringify({ residents: ['view'], leases: ['view', 'manage'] }),
      createdAt: new Date(0),
      updatedAt: new Date(0),
    };

    beforeEach(() => {
      prisma.member.findFirst.mockResolvedValue({ status: 'ACTIVE', role: LEASING_AGENT_ID, organizationId: 'org-1' });
    });

    it('grants exactly the codes the role stores, read from the membership organization', async () => {
      prisma.organizationRole.findMany.mockResolvedValue([leasingAgent]);

      await expect(service.resolve(requestFor('org-1') as never)).resolves.toEqual({
        organizationId: 'org-1',
        role: LEASING_AGENT_ID,
        roleName: 'Leasing agent',
        audience: 'staff',
        permissions: ['residents:view', 'leases:view', 'leases:manage'],
        propertyScope: PropertyScope.ALL,
      });
      expect(prisma.organizationRole.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { organizationId: 'org-1', role: { in: [LEASING_AGENT_ID] } } }),
      );
    });

    it('keeps working for holders after the role is turned off', async () => {
      prisma.organizationRole.findMany.mockResolvedValue([{ ...leasingAgent, isActive: false }]);

      await expect(service.resolve(requestFor('org-1') as never)).resolves.toMatchObject({
        permissions: ['residents:view', 'leases:view', 'leases:manage'],
      });
    });

    it('grants nothing when the role is not found in that organization', async () => {
      await expect(service.resolve(requestFor('org-1') as never)).resolves.toMatchObject({
        role: LEASING_AGENT_ID,
        roleName: null,
        audience: 'staff',
        permissions: [],
      });
    });

    it('grants nothing for an unreadable or out-of-catalog statement', async () => {
      for (const permission of ['not json', '["bills"]', JSON.stringify({ bills: ['fly'], ac: ['create'] })]) {
        prisma.organizationRole.findMany.mockResolvedValue([{ ...leasingAgent, permission }]);

        await expect(service.resolve(requestFor('org-1') as never)).resolves.toMatchObject({ permissions: [] });
      }
    });
  });

  it('resolves once per request', async () => {
    prisma.member.findFirst.mockResolvedValue({ status: 'ACTIVE', role: 'member' });
    const request = requestFor('org-1');

    const [first, second] = await Promise.all([
      service.resolve(request as never),
      service.resolve(request as never),
    ]);
    await service.resolve(requestFor('org-1') as never);

    expect(second).toBe(first);
    expect(prisma.member.findFirst).toHaveBeenCalledTimes(2);
  });

  it('reads the membership once for the audience and the permissions', async () => {
    prisma.member.findFirst.mockResolvedValue({ status: 'ACTIVE', role: 'member', organizationId: 'org-1' });
    const request = requestFor('org-1');

    await expect(service.membershipOf(request as never)).resolves.toMatchObject({ role: 'member' });
    await expect(service.resolve(request as never)).resolves.toMatchObject({ role: 'member' });

    expect(prisma.member.findFirst).toHaveBeenCalledTimes(1);
  });

  it('reports the role of any membership without an active organization, but grants nothing', async () => {
    prisma.member.findFirst.mockResolvedValue({ status: 'ACTIVE', role: 'admin', organizationId: 'org-1' });

    await expect(service.resolve(requestFor() as never)).resolves.toEqual({
      organizationId: null,
      role: 'admin',
      roleName: 'Admin',
      audience: 'staff',
      permissions: [],
      propertyScope: PropertyScope.NONE,
    });
    expect(prisma.member.findFirst).toHaveBeenCalledWith({
      where: { userId: 'user-1' },
      orderBy: { status: 'asc' },
      select: { role: true, status: true, organizationId: true, propertyIds: true, grantedPermissions: true },
    });
  });

  it('grants nothing to a user who is not a member of the active organization', async () => {
    prisma.member.findFirst.mockResolvedValue(null);

    await expect(service.resolve(requestFor('org-1') as never)).resolves.toMatchObject({
      role: null,
      audience: 'staff',
      permissions: [],
    });
  });

  it('marks dedicated app roles with their audience and no permissions', async () => {
    prisma.member.findFirst.mockResolvedValue({ status: 'ACTIVE', role: 'parking_attendant' });

    await expect(service.resolve(requestFor('org-1') as never)).resolves.toMatchObject({
      role: 'parking_attendant',
      audience: 'parking',
      permissions: [],
    });
  });

  it('adds the codes given to an attendant, and only those an attendant may hold', async () => {
    prisma.member.findFirst.mockResolvedValue({
      status: 'ACTIVE',
      role: 'parking_attendant',
      organizationId: 'org-1',
      grantedPermissions: ['parking_passes:administer', 'payments:void'],
    });

    await expect(service.resolve(requestFor('org-1') as never)).resolves.toMatchObject({
      audience: 'parking',
      permissions: ['parking_passes:administer'],
    });
    await expect(service.resolve(requestFor() as never)).resolves.toMatchObject({ permissions: [] });
  });

  it('ignores codes stored on a membership that is not an attendant', async () => {
    prisma.member.findFirst.mockResolvedValue({
      status: 'ACTIVE',
      role: 'resident',
      organizationId: 'org-1',
      grantedPermissions: ['parking_passes:administer'],
    });

    await expect(service.resolve(requestFor('org-1') as never)).resolves.toMatchObject({ permissions: [] });
  });

  describe('a member deactivated in one organization', () => {
    // Org A turned them off; org B did not. The fake honors the query's filters.
    const memberships = [
      { userId: 'user-1', organizationId: 'org-a', role: 'admin', status: 'DEACTIVATED' },
      { userId: 'user-1', organizationId: 'org-b', role: 'admin', status: 'ACTIVE' },
    ];
    const findFirst = ({ where }: { where: Record<string, string> }) =>
      Promise.resolve(
        memberships.find((membership) =>
          Object.entries(where).every(([field, value]) => membership[field as keyof typeof membership] === value),
        ) ?? null,
      );

    beforeEach(() => prisma.member.findFirst.mockImplementation(findFirst));

    it('holds no role and no permissions there', async () => {
      await expect(service.resolve(requestFor('org-a') as never)).resolves.toEqual({
        organizationId: 'org-a',
        role: null,
        roleName: null,
        audience: 'staff',
        permissions: [],
        propertyScope: PropertyScope.NONE,
      });
    });

    it('still names the membership, so its audience can be refused', async () => {
      await expect(service.membershipOf(requestFor('org-a') as never)).resolves.toMatchObject({
        role: 'admin',
        status: 'DEACTIVATED',
      });
    });

    it('keeps every permission in the organization that did not', async () => {
      await expect(service.resolve(requestFor('org-b') as never)).resolves.toMatchObject({
        organizationId: 'org-b',
        role: 'admin',
        permissions: ALL_PERMISSIONS,
      });
    });
  });

  describe('property limits', () => {
    const scopeFor = async (membership: { role: string; propertyIds: string[] } | null) => {
      prisma.member.findFirst.mockResolvedValue(membership && { status: 'ACTIVE', ...membership, organizationId: 'org-1' });
      return (await service.resolve(requestFor('org-1') as never)).propertyScope;
    };

    it('limits a member to the properties stored on their membership', async () => {
      const scope = await scopeFor({ role: 'member', propertyIds: ['property-a', 'property-b'] });

      expect(scope.isLimited).toBe(true);
      expect(scope.propertyIds).toEqual(['property-a', 'property-b']);
    });

    it('gives every property when the list is empty', async () => {
      await expect(scopeFor({ role: 'admin', propertyIds: [] })).resolves.toBe(PropertyScope.ALL);
    });

    it('never limits an owner, whatever is stored', async () => {
      await expect(scopeFor({ role: 'owner', propertyIds: ['property-a'] })).resolves.toBe(PropertyScope.ALL);
    });

    it('gives no property at all without a membership in the active organization', async () => {
      const scope = await scopeFor(null);

      expect(scope).toBe(PropertyScope.NONE);
      expect(scope.includes('property-a')).toBe(false);
    });
  });

  it('skips the lookup when nobody is signed in', async () => {
    await expect(service.resolve({ session: null } as never)).resolves.toMatchObject({ permissions: [] });
    expect(prisma.member.findFirst).not.toHaveBeenCalled();
  });
});
