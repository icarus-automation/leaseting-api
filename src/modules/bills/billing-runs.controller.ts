import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { OrgRoles } from '@thallesp/nestjs-better-auth';

import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { LateFeePostingService, LateFeeRunResult } from '../late-fees/late-fee-posting.service';
import { CreateUtilityRunDTO, PreviewUtilityRunDTO } from './dto/utility-run.dto';
import { RentBillingService, RentRunResult } from './rent-billing.service';
import { UtilityRunPreviewRow, UtilityRunResult, UtilityRunsService } from './utility-runs.service';

@Controller()
@OrgRoles(['owner', 'admin', 'member'])
export class BillingRunsController {
  constructor(
    private readonly rentBilling: RentBillingService,
    private readonly lateFeePosting: LateFeePostingService,
    private readonly utilityRuns: UtilityRunsService,
    private readonly tenantPrisma: TenantPrismaService,
  ) {}

  @Post('bills/rent-run')
  async runRentBilling(): Promise<RentRunResult> {
    return this.rentBilling.runForOrganization(this.tenantPrisma.organizationId);
  }

  @Post('bills/late-fee-run')
  async runLateFeeBilling(): Promise<LateFeeRunResult> {
    return this.lateFeePosting.runForOrganization(this.tenantPrisma.organizationId);
  }

  @Get('bills/utility-run/preview')
  async previewUtilityRun(@Query() query: PreviewUtilityRunDTO): Promise<UtilityRunPreviewRow[]> {
    return this.utilityRuns.previewRun(query);
  }

  @Post('bills/utility-run')
  async createUtilityRun(@Body() body: CreateUtilityRunDTO): Promise<UtilityRunResult> {
    return this.utilityRuns.createRun(body);
  }
}
