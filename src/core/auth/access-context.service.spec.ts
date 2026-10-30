import { AccessContextService } from './access-context.service';
import { ALL_PERMISSIONS } from './permissions';

describe('AccessContextService', () => {
  const prisma = { member: { findFirst: jest.fn() } };
  const service = new AccessContextService(prisma as never);

  const requestFor = (activeOrganizationId?: string) => ({
    session: { user: { id: 'user-1' }, session: { activeOrganizationId } },
  });

  beforeEach(() => jest.clearAllMocks());

  it('reads the role in the active organization and the permissions it grants', async () => {
    prisma.member.findFirst.mockResolvedValue({ role: 'admin' });

    await expect(service.resolve(requestFor('org-1') as never)).resolves.toEqual({
      organizationId: 'org-1',
      role: 'admin',
      audience: 'staff',
      permissions: ALL_PERMISSIONS,
    });
    expect(prisma.member.findFirst).toHaveBeenCalledWith({
      where: { userId: 'user-1', organizationId: 'org-1', status: 'ACTIVE' },
      select: { role: true },
    });
  });

  it('resolves once per request', async () => {
    prisma.member.findFirst.mockResolvedValue({ role: 'member' });
    const request = requestFor('org-1');

    const [first, second] = await Promise.all([
      service.resolve(request as never),
      service.resolve(request as never),
    ]);
    await service.resolve(requestFor('org-1') as never);

    expect(second).toBe(first);
    expect(prisma.member.findFirst).toHaveBeenCalledTimes(2);
  });

  it('reports the role of any membership without an active organization, but grants nothing', async () => {
    prisma.member.findFirst.mockResolvedValue({ role: 'admin' });

    await expect(service.resolve(requestFor() as never)).resolves.toEqual({
      organizationId: null,
      role: 'admin',
      audience: 'staff',
      permissions: [],
    });
    expect(prisma.member.findFirst).toHaveBeenCalledWith({
      where: { userId: 'user-1', status: 'ACTIVE' },
      select: { role: true },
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
    prisma.member.findFirst.mockResolvedValue({ role: 'parking_attendant' });

    await expect(service.resolve(requestFor('org-1') as never)).resolves.toMatchObject({
      role: 'parking_attendant',
      audience: 'parking',
      permissions: [],
    });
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
        audience: 'staff',
        permissions: [],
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

  it('skips the lookup when nobody is signed in', async () => {
    await expect(service.resolve({ session: null } as never)).resolves.toMatchObject({ permissions: [] });
    expect(prisma.member.findFirst).not.toHaveBeenCalled();
  });
});
