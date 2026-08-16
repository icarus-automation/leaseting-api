import { NotFoundException } from '@nestjs/common';

import { UsersController } from './users.controller';
import { UsersService } from './users.service';

describe('UsersController', () => {
  const usersService = {
    getAllUsers: jest.fn(),
    findUserById: jest.fn(),
  };

  const controller = new UsersController(usersService as unknown as UsersService);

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
});
