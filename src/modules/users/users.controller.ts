import { Controller, Get, NotFoundException, Param, ParseUUIDPipe } from '@nestjs/common';
import { OrgRoles, Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';
import { User } from '@prisma/client';

import { AllowAudience } from '../../core/auth/allow-audience.decorator';
import { Audience, audienceOf } from '../../core/auth/organization-roles';
import { env } from '../../core/config/env.config';
import { PrismaService } from '../../core/database/prisma.service';
import { UsersService } from './users.service';

export interface CurrentUserResponse {
  id: string;
  name: string;
  displayName: string;
  email: string;
  image?: string | null;
  role?: string | null;
  organizationRole: string | null;
  /** Which client app this session belongs to. Clients reject the ones that are not theirs. */
  audience: Audience;
  features: { sms: boolean };
}

@Controller('users')
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
    private readonly prisma: PrismaService,
  ) {}

  @Get('me')
  @AllowAudience('tenant', 'parking')
  async getCurrentUser(@Session() session: UserSession): Promise<CurrentUserResponse> {
    const organizationId = session.session.activeOrganizationId;
    const membership = organizationId
      ? await this.prisma.member.findFirst({
          where: { userId: session.user.id, organizationId },
          select: { role: true },
        })
      : await this.prisma.member.findFirst({
          where: { userId: session.user.id },
          select: { role: true },
        });

    const organizationRole = membership?.role ?? null;
    const systemRole = session.user.role;
    return {
      id: session.user.id,
      name: session.user.name,
      displayName: session.user.name,
      email: session.user.email,
      image: session.user.image,
      role: Array.isArray(systemRole) ? systemRole[0] : systemRole,
      organizationRole,
      audience: audienceOf(organizationRole),
      features: {
        sms: Boolean(env.SEMAPHORE_API_KEY),
      },
    };
  }

  @Get()
  @OrgRoles(['owner', 'admin', 'member'])
  getAllUsers(): Promise<User[]> {
    return this.usersService.getAllUsers();
  }

  @Get(':id')
  @OrgRoles(['owner', 'admin', 'member'])
  async findUserById(@Param('id', ParseUUIDPipe) id: string): Promise<User> {
    const user = await this.usersService.findUserById(id);
    if (!user) throw new NotFoundException('User not found');
    return user;
  }
}
