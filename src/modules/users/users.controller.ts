import { Controller, Get, NotFoundException, Param, ParseUUIDPipe, Req } from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';
import { User } from '@prisma/client';

import { AccessContextService } from '../../core/auth/access-context.service';
import type { RequestWithSession } from '../../core/auth/access-context.service';
import { AllowAudience } from '../../core/auth/allow-audience.decorator';
import { Audience } from '../../core/auth/organization-roles';
import type { Permission } from '../../core/auth/permissions';
import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { env } from '../../core/config/env.config';
import { UsersService } from './users.service';

export interface CurrentUserResponse {
  id: string;
  name: string;
  displayName: string;
  email: string;
  image?: string | null;
  role?: string | null;
  organizationRole: string | null;
  audience: Audience;
  /** Permission codes in the active organization. Empty for app-only accounts. */
  permissions: readonly Permission[];
  features: { sms: boolean };
}

@Controller('users')
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
    private readonly accessContext: AccessContextService,
  ) {}

  @Get('me')
  @AllowAudience('tenant', 'parking')
  async getCurrentUser(
    @Session() session: UserSession,
    @Req() request: RequestWithSession,
  ): Promise<CurrentUserResponse> {
    const access = await this.accessContext.resolve(request);
    const systemRole = session.user.role;
    return {
      id: session.user.id,
      name: session.user.name,
      displayName: session.user.name,
      email: session.user.email,
      image: session.user.image,
      role: Array.isArray(systemRole) ? systemRole[0] : systemRole,
      organizationRole: access.role,
      audience: access.audience,
      permissions: access.permissions,
      features: {
        sms: Boolean(env.SEMAPHORE_API_KEY),
      },
    };
  }

  @Get()
  @RequirePermission('members:view')
  getAllUsers(): Promise<User[]> {
    return this.usersService.getAllUsers();
  }

  @Get(':id')
  @RequirePermission('members:view')
  async findUserById(@Param('id', ParseUUIDPipe) id: string): Promise<User> {
    const user = await this.usersService.findUserById(id);
    if (!user) throw new NotFoundException('User not found');
    return user;
  }
}
