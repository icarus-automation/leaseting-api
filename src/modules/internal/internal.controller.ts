import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { Organization, User } from '@prisma/client';
import { Roles } from '@thallesp/nestjs-better-auth';

import { CreateOrganizationDTO } from './dto/create-organization.dto';
import { CreateOrganizationUserDTO } from './dto/create-organization-user.dto';
import { InternalService, ProvisionOrganizationResult } from './internal.service';

// Operator-only endpoints for manual tenant onboarding (no public/self-service signup, triggered
// via Postman). @Roles(['admin']) checks the Better Auth admin-plugin system role on user.role --
// i.e. the seeded platform super admin. Organization member roles cannot reach these routes.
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

  // Adds an org admin/member account to an existing tenant on request.
  @Post(':organizationId/users')
  async createOrganizationUser(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Body() body: CreateOrganizationUserDTO,
  ): Promise<User> {
    return this.internalService.createOrganizationUser(organizationId, body);
  }
}
