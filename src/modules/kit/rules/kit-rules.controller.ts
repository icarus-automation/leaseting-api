import { Controller, Post } from '@nestjs/common';

import { RequirePermission } from '../../../core/auth/require-permission.decorator';
import { TenantPrismaService } from '../../../core/database/tenant-prisma.service';
import { KitRulesService, KitRunResult } from './kit-rules.service';

@Controller()
export class KitRulesController {
  constructor(
    private readonly kitRules: KitRulesService,
    private readonly tenantPrisma: TenantPrismaService,
  ) {}

  @Post('kit/sweep')
  @RequirePermission('kit:use')
  async runSweep(): Promise<KitRunResult> {
    return this.kitRules.runForOrganization(this.tenantPrisma.organizationId);
  }
}
