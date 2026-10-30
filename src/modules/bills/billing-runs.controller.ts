import { Body, Controller, Get, Post, Query } from '@nestjs/common';

import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { LateFeePostingService, LateFeeRunResult } from '../late-fees/late-fee-posting.service';
import { CreateUtilityRunDTO, PreviewUtilityRunDTO } from './dto/utility-run.dto';
import { RentBillingService, RentRunResult } from './rent-billing.service';
import { UtilityRunPreviewRow, UtilityRunResult, UtilityRunsService } from './utility-runs.service';

@Controller()
export class BillingRunsController {
  constructor(
    private readonly rentBilling: RentBillingService,
    private readonly lateFeePosting: LateFeePostingService,
    private readonly utilityRuns: UtilityRunsService,
    private readonly tenantPrisma: TenantPrismaService,
  ) {}

  @Post('bills/rent-run')
  @RequirePermission('bills:manage')
  async runRentBilling(): Promise<RentRunResult> {
    return this.rentBilling.runForOrganization(this.tenantPrisma.organizationId);
  }

  @Post('bills/late-fee-run')
  @RequirePermission('bills:manage')
  async runLateFeeBilling(): Promise<LateFeeRunResult> {
    return this.lateFeePosting.runForOrganization(this.tenantPrisma.organizationId);
  }

  @Get('bills/utility-run/preview')
  @RequirePermission('bills:manage')
  async previewUtilityRun(@Query() query: PreviewUtilityRunDTO): Promise<UtilityRunPreviewRow[]> {
    return this.utilityRuns.previewRun(query);
  }

  @Post('bills/utility-run')
  @RequirePermission('bills:manage')
  async createUtilityRun(@Body() body: CreateUtilityRunDTO): Promise<UtilityRunResult> {
    return this.utilityRuns.createRun(body);
  }
}
