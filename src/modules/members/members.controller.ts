import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';
import type { Request } from 'express';

import { PaginatedResponse } from '../../common/responses/paginated-api.response';
import { RequireAnyPermission, RequirePermission } from '../../core/auth/require-permission.decorator';
import { ChangeMemberRoleDTO } from './dto/change-member-role.dto';
import { FilterMembersDTO } from './dto/filter-members.dto';
import { SetPropertyAccessDTO } from './dto/set-property-access.dto';
import { MemberResponse, toAuditActor } from './member-records';
import { MembersService, OwnershipTransferResponse } from './members.service';
import { PropertyAccessResponse } from './property-access';

@Controller('members')
export class MembersController {
  constructor(private readonly membersService: MembersService) {}

  @Get()
  @RequirePermission('members:view')
  async getAllMembers(@Query() query: FilterMembersDTO): Promise<PaginatedResponse<MemberResponse>> {
    return this.membersService.getAllMembers(query);
  }

  @Get(':memberId/property-access')
  @RequirePermission('members:view')
  async getMemberPropertyAccess(
    @Param('memberId', ParseUUIDPipe) memberId: string,
  ): Promise<PropertyAccessResponse> {
    return this.membersService.getMemberPropertyAccess(memberId);
  }

  /** Staff only: a parking attendant's limits change on its own route. */
  @Put(':memberId/property-access')
  @RequirePermission('members:update')
  async setMemberPropertyAccess(
    @Param('memberId', ParseUUIDPipe) memberId: string,
    @Body() body: SetPropertyAccessDTO,
    @Session() session: UserSession,
  ): Promise<MemberResponse> {
    return this.membersService.setMemberPropertyAccess(toAuditActor(session), memberId, body);
  }

  @Patch(':memberId/role')
  @RequirePermission('members:update')
  async changeMemberRole(
    @Param('memberId', ParseUUIDPipe) memberId: string,
    @Body() body: ChangeMemberRoleDTO,
    @Session() session: UserSession,
    @Req() request: Request,
  ): Promise<MemberResponse> {
    return this.membersService.changeMemberRole(toAuditActor(session), memberId, body, request.headers);
  }

  @Post(':memberId/deactivate')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('members:deactivate')
  async deactivateMember(
    @Param('memberId', ParseUUIDPipe) memberId: string,
    @Session() session: UserSession,
  ): Promise<MemberResponse> {
    return this.membersService.deactivateMember(toAuditActor(session), memberId);
  }

  @Post(':memberId/reactivate')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('members:deactivate')
  async reactivateMember(
    @Param('memberId', ParseUUIDPipe) memberId: string,
    @Session() session: UserSession,
  ): Promise<MemberResponse> {
    return this.membersService.reactivateMember(toAuditActor(session), memberId);
  }

  /** A fresh invite link. Residents need residents:manage_access. Other roles need members:invite. */
  @Post(':memberId/resend-invite')
  @HttpCode(HttpStatus.OK)
  @RequireAnyPermission('residents:manage_access', 'members:invite')
  async resendInvite(
    @Param('memberId', ParseUUIDPipe) memberId: string,
    @Session() session: UserSession,
  ): Promise<{ ok: true }> {
    return this.membersService.resendInvite(toAuditActor(session), memberId);
  }

  /** Emails a password reset. The service keeps this to owners and admins. */
  @Post(':memberId/password-reset')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('members:update')
  async sendMemberPasswordReset(
    @Param('memberId', ParseUUIDPipe) memberId: string,
    @Session() session: UserSession,
  ): Promise<{ ok: true }> {
    return this.membersService.sendMemberPasswordReset(toAuditActor(session), memberId);
  }

  /** Gated like a role change; the service lets only the owner through. */
  @Post(':memberId/transfer-ownership')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('members:update')
  async transferOwnership(
    @Param('memberId', ParseUUIDPipe) memberId: string,
    @Session() session: UserSession,
    @Req() request: Request,
  ): Promise<OwnershipTransferResponse> {
    return this.membersService.transferOwnership(toAuditActor(session), memberId, request.headers);
  }
}
