import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { OrgRoles } from '@thallesp/nestjs-better-auth';

import { ActivateTenantAccessDTO } from './dto/activate-tenant-access.dto';
import { PortalAccessResponse, TenantAccountsService } from './tenant-accounts.service';

@Controller('tenants/:tenantId/portal-access')
@OrgRoles(['owner', 'admin', 'member'])
export class TenantAccountsController {
  constructor(private readonly tenantAccounts: TenantAccountsService) {}

  @Get()
  async getPortalAccess(@Param('tenantId', ParseUUIDPipe) tenantId: string): Promise<PortalAccessResponse> {
    return this.tenantAccounts.getPortalAccess(tenantId);
  }

  @Post('activate')
  @OrgRoles(['owner', 'admin'])
  async activateAccess(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Body() body: ActivateTenantAccessDTO,
  ): Promise<PortalAccessResponse> {
    return this.tenantAccounts.activateAccess(tenantId, body.email);
  }

  @Post('reset')
  @OrgRoles(['owner', 'admin'])
  async resetAccess(@Param('tenantId', ParseUUIDPipe) tenantId: string): Promise<PortalAccessResponse> {
    return this.tenantAccounts.resetAccess(tenantId);
  }

  @Post('disable')
  @OrgRoles(['owner', 'admin'])
  async disableAccess(@Param('tenantId', ParseUUIDPipe) tenantId: string): Promise<PortalAccessResponse> {
    return this.tenantAccounts.disableAccess(tenantId);
  }

  @Post('reactivate')
  @OrgRoles(['owner', 'admin'])
  async reactivateAccess(@Param('tenantId', ParseUUIDPipe) tenantId: string): Promise<PortalAccessResponse> {
    return this.tenantAccounts.reactivateAccess(tenantId);
  }
}
