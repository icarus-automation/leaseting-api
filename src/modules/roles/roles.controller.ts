import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { toAuditActor } from '../members/member-records';
import { CreateRoleDTO } from './dto/create-role.dto';
import { DuplicateRoleDTO } from './dto/duplicate-role.dto';
import { FilterRolesDTO } from './dto/filter-roles.dto';
import { SetRoleActiveDTO } from './dto/set-role-active.dto';
import { UpdateRoleDTO } from './dto/update-role.dto';
import { ParseRoleIdPipe } from './role-id';
import { RoleResponse } from './role-records';
import { RolesService } from './roles.service';

/** `:roleId` is a system role's name (`member`) or a custom role's id. */
@Controller('roles')
export class RolesController {
  constructor(private readonly rolesService: RolesService) {}

  @Get()
  @RequirePermission('roles:view')
  async getAllRoles(@Query() query: FilterRolesDTO): Promise<RoleResponse[]> {
    return this.rolesService.getAllRoles(query);
  }

  @Get(':roleId')
  @RequirePermission('roles:view')
  async getRole(@Param('roleId', ParseRoleIdPipe) roleId: string): Promise<RoleResponse> {
    return this.rolesService.getRole(roleId);
  }

  @Post()
  @RequirePermission('roles:manage')
  async createRole(@Body() body: CreateRoleDTO, @Session() session: UserSession): Promise<RoleResponse> {
    return this.rolesService.createRole(toAuditActor(session), body);
  }

  @Patch(':roleId')
  @RequirePermission('roles:manage')
  async updateRole(
    @Param('roleId', ParseRoleIdPipe) roleId: string,
    @Body() body: UpdateRoleDTO,
    @Session() session: UserSession,
  ): Promise<RoleResponse> {
    return this.rolesService.updateRole(toAuditActor(session), roleId, body);
  }

  @Post(':roleId/duplicate')
  @RequirePermission('roles:manage')
  async duplicateRole(
    @Param('roleId', ParseRoleIdPipe) roleId: string,
    @Body() body: DuplicateRoleDTO,
    @Session() session: UserSession,
  ): Promise<RoleResponse> {
    return this.rolesService.duplicateRole(toAuditActor(session), roleId, body);
  }

  @Patch(':roleId/active')
  @RequirePermission('roles:manage')
  async setRoleActive(
    @Param('roleId', ParseRoleIdPipe) roleId: string,
    @Body() body: SetRoleActiveDTO,
    @Session() session: UserSession,
  ): Promise<RoleResponse> {
    return this.rolesService.setRoleActive(toAuditActor(session), roleId, body);
  }

  @Delete(':roleId')
  @RequirePermission('roles:manage')
  async deleteRole(
    @Param('roleId', ParseRoleIdPipe) roleId: string,
    @Session() session: UserSession,
  ): Promise<RoleResponse> {
    return this.rolesService.deleteRole(toAuditActor(session), roleId);
  }
}
