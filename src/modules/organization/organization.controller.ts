import { Body, Controller, Get, Patch } from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { toAuditActor } from '../members/member-records';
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
    @Session() session: UserSession,
  ): Promise<OrganizationRecord> {
    return this.organizationService.updateOrganization(toOrganizationPatch(body), toAuditActor(session));
  }
}
