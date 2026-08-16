import { Controller, Get, NotFoundException, Param, ParseUUIDPipe } from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';
import { User } from '@prisma/client';

import { env } from '../../core/config/env.config';
import { UsersService } from './users.service';

@Controller('users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get('me')
  getCurrentUser(@Session() session: UserSession) {
    return {
      ...session.user,
      // Optional integrations the UI should show or hide up front.
      features: {
        sms: Boolean(env.SEMAPHORE_API_KEY),
      },
    };
  }

  @Get()
  getAllUsers(): Promise<User[]> {
    return this.usersService.getAllUsers();
  }

  @Get(':id')
  async findUserById(@Param('id', ParseUUIDPipe) id: string): Promise<User> {
    const user = await this.usersService.findUserById(id);
    if (!user) throw new NotFoundException('User not found');
    return user;
  }
}
