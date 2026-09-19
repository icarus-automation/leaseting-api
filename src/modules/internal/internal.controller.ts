import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { Organization, User } from '@prisma/client';
import { Roles } from '@thallesp/nestjs-better-auth';

import { CreateOrganizationDTO } from './dto/create-organization.dto';
import { CreateOrganizationUserDTO } from './dto/create-organization-user.dto';
import { InternalService, ProvisionOrganizationResult } from './internal.service';

@Controller('internal/organizations')
@Roles(['admin'])
export class InternalController {
  constructor(private readonly internalService: InternalService) {}

  @Post()
  async createOrganization(@Body() body: CreateOrganizationDTO): Promise<ProvisionOrganizationResult> {
    return this.internalService.createOrganization(body);
  }

  @Get()
  async getAllOrganizations(): Promise<Organization[]> {
    return this.internalService.getAllOrganizations();
  }

  @Post(':organizationId/users')
  async createOrganizationUser(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Body() body: CreateOrganizationUserDTO,
  ): Promise<User> {
    return this.internalService.createOrganizationUser(organizationId, body);
  }
}
