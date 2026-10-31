import { Controller, Post } from '@nestjs/common';

import { PropertyScopeService } from '../../../core/auth/property-scope.service';
import { RequirePermission } from '../../../core/auth/require-permission.decorator';
import { TenantPrismaService } from '../../../core/database/tenant-prisma.service';
import { KitRulesService, KitRunResult } from './kit-rules.service';

@Controller()
export class KitRulesController {
  constructor(
    private readonly kitRules: KitRulesService,
    private readonly tenantPrisma: TenantPrismaService,
    private readonly propertyScope: PropertyScopeService,
  ) {}

  /** Re-checks every property and reports the organization's counts, so it takes every property. */
  @Post('kit/sweep')
  @RequirePermission('kit:use')
  async runSweep(): Promise<KitRunResult> {
    await this.propertyScope.assertAllProperties();
    return this.kitRules.runForOrganization(this.tenantPrisma.organizationId);
  }
}
