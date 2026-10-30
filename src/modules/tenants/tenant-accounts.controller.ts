import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';

import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { ActivateTenantAccessDTO } from './dto/activate-tenant-access.dto';
import { PortalAccessResponse, TenantAccountsService } from './tenant-accounts.service';

@Controller('tenants/:tenantId/portal-access')
export class TenantAccountsController {
  constructor(private readonly tenantAccounts: TenantAccountsService) {}

  @Get()
  @RequirePermission('tenants:view')
  async getPortalAccess(@Param('tenantId', ParseUUIDPipe) tenantId: string): Promise<PortalAccessResponse> {
    return this.tenantAccounts.getPortalAccess(tenantId);
  }

  @Post('activate')
  @RequirePermission('tenants:manage_access')
  async activateAccess(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Body() body: ActivateTenantAccessDTO,
  ): Promise<PortalAccessResponse> {
    return this.tenantAccounts.activateAccess(tenantId, body.email);
  }

  @Post('reset')
  @RequirePermission('tenants:manage_access')
  async resetAccess(@Param('tenantId', ParseUUIDPipe) tenantId: string): Promise<PortalAccessResponse> {
    return this.tenantAccounts.resetAccess(tenantId);
  }

  @Post('disable')
  @RequirePermission('tenants:manage_access')
  async disableAccess(@Param('tenantId', ParseUUIDPipe) tenantId: string): Promise<PortalAccessResponse> {
    return this.tenantAccounts.disableAccess(tenantId);
  }

  @Post('reactivate')
  @RequirePermission('tenants:manage_access')
  async reactivateAccess(@Param('tenantId', ParseUUIDPipe) tenantId: string): Promise<PortalAccessResponse> {
    return this.tenantAccounts.reactivateAccess(tenantId);
  }
}
