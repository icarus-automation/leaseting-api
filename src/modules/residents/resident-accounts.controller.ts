import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { toAuditActor } from '../members/member-records';
import { ActivateResidentAccessDTO } from './dto/activate-resident-access.dto';
import { PortalAccessResponse, ResidentAccountsService } from './resident-accounts.service';

@Controller('residents/:residentId/portal-access')
export class ResidentAccountsController {
  constructor(private readonly residentAccounts: ResidentAccountsService) {}

  @Get()
  @RequirePermission('residents:view')
  async getPortalAccess(@Param('residentId', ParseUUIDPipe) residentId: string): Promise<PortalAccessResponse> {
    return this.residentAccounts.getPortalAccess(residentId);
  }

  @Post('activate')
  @RequirePermission('residents:manage_access')
  async activateAccess(
    @Param('residentId', ParseUUIDPipe) residentId: string,
    @Body() body: ActivateResidentAccessDTO,
    @Session() session: UserSession,
  ): Promise<PortalAccessResponse> {
    return this.residentAccounts.activateAccess(residentId, body.email, toAuditActor(session));
  }

  @Post('reset')
  @RequirePermission('residents:manage_access')
  async resetAccess(
    @Param('residentId', ParseUUIDPipe) residentId: string,
    @Session() session: UserSession,
  ): Promise<PortalAccessResponse> {
    return this.residentAccounts.resetAccess(residentId, toAuditActor(session));
  }

  @Post('disable')
  @RequirePermission('residents:manage_access')
  async disableAccess(
    @Param('residentId', ParseUUIDPipe) residentId: string,
    @Session() session: UserSession,
  ): Promise<PortalAccessResponse> {
    return this.residentAccounts.disableAccess(residentId, toAuditActor(session));
  }

  @Post('reactivate')
  @RequirePermission('residents:manage_access')
  async reactivateAccess(
    @Param('residentId', ParseUUIDPipe) residentId: string,
    @Session() session: UserSession,
  ): Promise<PortalAccessResponse> {
    return this.residentAccounts.reactivateAccess(residentId, toAuditActor(session));
  }
}
