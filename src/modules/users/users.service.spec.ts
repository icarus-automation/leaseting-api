import { PrismaService } from '../../core/database/prisma.service';
import { UsersService } from './users.service';

describe('UsersService', () => {
  const prisma = {
    user: { findMany: jest.fn(), findFirst: jest.fn() },
  };

  const service = new UsersService(prisma as unknown as PrismaService);

  beforeEach(() => jest.clearAllMocks());

  it('lists only the members of the given organization', async () => {
    const users = [{ id: 'user-1' }];
    prisma.user.findMany.mockResolvedValue(users);

    await expect(service.getAllUsers('org-1')).resolves.toBe(users);
    expect(prisma.user.findMany).toHaveBeenCalledWith({
      where: { members: { some: { organizationId: 'org-1' } } },
    });
  });

  it('finds a user by id only through a membership in the given organization', async () => {
    prisma.user.findFirst.mockResolvedValue({ id: 'user-1' });

    await service.findUserById('user-1', 'org-1');

    expect(prisma.user.findFirst).toHaveBeenCalledWith({
      where: { id: 'user-1', members: { some: { organizationId: 'org-1' } } },
    });
  });

  it('returns nobody from another organization', async () => {
    // A user who belongs only to org-2: the membership filter matches nothing.
    prisma.user.findMany.mockImplementation(({ where }: { where: { members: { some: { organizationId: string } } } }) =>
      Promise.resolve(where.members.some.organizationId === 'org-2' ? [{ id: 'user-2' }] : []),
    );

    await expect(service.getAllUsers('org-1')).resolves.toEqual([]);
  });
});
