import { Body, Controller, Get, Patch } from '@nestjs/common';

import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { toOrganizationPatch, UpdateOrganizationDTO } from './dto/update-organization.dto';
import type { OrganizationRecord } from './organization-patch';
import { OrganizationService } from './organization.service';

@Controller('organization')
export class OrganizationController {
  constructor(private readonly organizationService: OrganizationService) {}

  @Get()
  @RequirePermission('organization:view')
  async getOrganization(): Promise<OrganizationRecord> {
    return this.organizationService.getOrganization();
  }

  @Patch()
  @RequirePermission('organization:update')
  async updateOrganization(
    @Body() body: UpdateOrganizationDTO,
  ): Promise<OrganizationRecord> {
    return this.organizationService.updateOrganization(toOrganizationPatch(body));
  }
}
