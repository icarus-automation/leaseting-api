import { Controller, Post } from '@nestjs/common';
import { OrgRoles } from '@thallesp/nestjs-better-auth';

import { TenantPrismaService } from '../../../core/database/tenant-prisma.service';
import { KitRulesService, KitRunResult } from './kit-rules.service';

@Controller()
@OrgRoles(['owner', 'admin', 'member'])
export class KitRulesController {
  constructor(
    private readonly kitRules: KitRulesService,
    private readonly tenantPrisma: TenantPrismaService,
  ) {}

  @Post('kit/sweep')
  async runSweep(): Promise<KitRunResult> {
    return this.kitRules.runForOrganization(this.tenantPrisma.organizationId);
  }
}
