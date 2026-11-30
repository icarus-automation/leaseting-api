import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';
import { User } from '@prisma/client';

import { AccessContextService } from '../../core/auth/access-context.service';
import type { RequestWithSession } from '../../core/auth/access-context.service';
import { AllowAudience } from '../../core/auth/allow-audience.decorator';
import { Audience } from '../../core/auth/organization-roles';
import type { Permission } from '../../core/auth/permissions';
import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { SignedIn } from '../../core/auth/signed-in.decorator';
import { env } from '../../core/config/env.config';
import type { PropertyAccessResponse } from '../members/property-access';
import { AccountPasswordService } from './account-password.service';
import { AddPasswordDTO } from './dto/add-password.dto';
import { UsersService } from './users.service';

export interface CurrentUserResponse {
  id: string;
  name: string;
  displayName: string;
  email: string;
  image?: string | null;
  role?: string | null;
  /** A system role's name, or a custom role's id. */
  organizationRole: string | null;
  /** The role's label or custom name. */
  organizationRoleName: string | null;
  audience: Audience;
  /** Permission codes in the active organization. App-only accounts hold none, except those given to an attendant. */
  permissions: readonly Permission[];
  /** The properties the caller works with in the active organization. */
  propertyAccess: PropertyAccessResponse;
  /** False for someone who signs in with Google only: settings offer "Add password". */
  hasPassword: boolean;
  features: { sms: boolean };
}

@Controller('users')
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
    private readonly accessContext: AccessContextService,
    private readonly accountPassword: AccountPasswordService,
  ) {}

  @Get('me')
  @AllowAudience('resident', 'parking')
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
      organizationRoleName: access.roleName,
      audience: access.audience,
      permissions: access.permissions,
      propertyAccess: await this.usersService.getPropertyAccess(access.organizationId, access.propertyScope),
      hasPassword: await this.accountPassword.hasPassword(session.user.id),
      features: {
        sms: Boolean(env.SEMAPHORE_API_KEY),
      },
    };
  }

  /** Adds a password for someone who has none, e.g. after joining with Google. 409 when one is set. */
  @Post('me/password')
  @HttpCode(HttpStatus.OK)
  @SignedIn()
  async addPassword(
    @Body() body: AddPasswordDTO,
    @Session() session: UserSession,
    @Req() request: RequestWithSession,
  ): Promise<{ hasPassword: true }> {
    await this.accountPassword.addPassword(session.user.id, request.headers, body.newPassword);
    return { hasPassword: true };
  }

  @Get()
  @RequirePermission('members:view')
  async getAllUsers(@Req() request: RequestWithSession): Promise<User[]> {
    return this.usersService.getAllUsers(await this.activeOrganizationId(request));
  }

  @Get(':id')
  @RequirePermission('members:view')
  async findUserById(@Param('id', ParseUUIDPipe) id: string, @Req() request: RequestWithSession): Promise<User> {
    const user = await this.usersService.findUserById(id, await this.activeOrganizationId(request));
    if (!user) throw new NotFoundException('User not found');
    return user;
  }

  // The permission guard only lets a request with an active organization this far.
  private async activeOrganizationId(request: RequestWithSession): Promise<string> {
    const { organizationId } = await this.accessContext.resolve(request);
    if (!organizationId) throw new ForbiddenException('No active organization selected for this request');
    return organizationId;
  }
}
