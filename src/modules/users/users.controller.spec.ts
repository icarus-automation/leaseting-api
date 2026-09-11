import { NotFoundException } from '@nestjs/common';

import { UsersController } from './users.controller';
import { UsersService } from './users.service';

describe('UsersController', () => {
  const usersService = {
    getAllUsers: jest.fn(),
    findUserById: jest.fn(),
  };

  const controller = new UsersController(
    usersService as unknown as UsersService,
    { member: { findFirst: jest.fn() } } as never,
  );

  beforeEach(() => jest.clearAllMocks());

  it('delegates listing to the service', async () => {
    const users = [{ id: 'user-1' }];
    usersService.getAllUsers.mockResolvedValue(users);

    await expect(controller.getAllUsers()).resolves.toBe(users);
  });

  it('throws NotFound for an unknown user id', async () => {
    usersService.findUserById.mockResolvedValue(null);

    await expect(controller.findUserById('missing')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('labels a tenant membership as the tenant audience', async () => {
    const prisma = { member: { findFirst: jest.fn().mockResolvedValue({ role: 'tenant' }) } };
    const users = new UsersController(usersService as unknown as UsersService, prisma as never);
    const session = { user: { id: 'u1', name: 'Ada', email: 'ada@example.com', image: null, role: 'user' }, session: { activeOrganizationId: 'org-1' } };

    await expect(users.getCurrentUser(session as never)).resolves.toMatchObject({
      audience: 'tenant',
      organizationRole: 'tenant',
    });
  });

  it('returns the account display name for a parking attendant', async () => {
    const prisma = {
      member: { findFirst: jest.fn().mockResolvedValue({ role: 'parking_attendant' }) },
    };
    const users = new UsersController(usersService as unknown as UsersService, prisma as never);
    const session = {
      user: {
        id: 'u1',
        name: 'Ana Reyes',
        email: 'ana@example.com',
        image: null,
        role: 'user',
      },
      session: { activeOrganizationId: 'org-1' },
    };

    await expect(users.getCurrentUser(session as never)).resolves.toMatchObject({
      displayName: 'Ana Reyes',
      organizationRole: 'parking_attendant',
      audience: 'parking',
    });
  });
});
