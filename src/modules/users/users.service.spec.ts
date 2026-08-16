import { PrismaService } from '../../core/database/prisma.service';
import { UsersService } from './users.service';

describe('UsersService', () => {
  const prisma = {
    user: { findMany: jest.fn(), findUnique: jest.fn() },
  };

  const service = new UsersService(prisma as unknown as PrismaService);

  beforeEach(() => jest.clearAllMocks());

  it('lists users through prisma', async () => {
    const users = [{ id: 'user-1' }];
    prisma.user.findMany.mockResolvedValue(users);

    await expect(service.getAllUsers()).resolves.toBe(users);
  });

  it('finds a user by id', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 'user-1' });

    await service.findUserById('user-1');

    expect(prisma.user.findUnique).toHaveBeenCalledWith({ where: { id: 'user-1' } });
  });
});
