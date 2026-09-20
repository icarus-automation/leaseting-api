import { Body, Controller, Get, Patch } from '@nestjs/common';
import { OrgRoles } from '@thallesp/nestjs-better-auth';

import { toOrganizationPatch, UpdateOrganizationDTO } from './dto/update-organization.dto';
import type { OrganizationRecord } from './organization-patch';
import { OrganizationService } from './organization.service';

@Controller('organization')
@OrgRoles(['owner', 'admin', 'member'])
export class OrganizationController {
  constructor(private readonly organizationService: OrganizationService) {}

  @Get()
  async getOrganization(): Promise<OrganizationRecord> {
    return this.organizationService.getOrganization();
  }

  @Patch()
  @OrgRoles(['owner', 'admin'])
  async updateOrganization(
    @Body() body: UpdateOrganizationDTO,
  ): Promise<OrganizationRecord> {
    return this.organizationService.updateOrganization(toOrganizationPatch(body));
  }
}
