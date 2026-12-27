import { Body, Controller, Get, Post, Query } from '@nestjs/common';

import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { LateFeePostingService, LateFeeRunResult } from '../late-fees/late-fee-posting.service';
import { ChangesBriefRecords } from '../morning-briefs/schedule/changes-brief-records.decorator';
import { CreateUtilityRunDTO, PreviewUtilityRunDTO } from './dto/utility-run.dto';
import {
  AssociationDuesBillingService,
  AssociationDuesRunPreview,
  AssociationDuesRunResult,
} from './association-dues-billing.service';
import { RentBillingService, RentRunPreview, RentRunResult } from './rent-billing.service';
import { UtilityRunPreviewRow, UtilityRunResult, UtilityRunsService } from './utility-runs.service';

@Controller()
@ChangesBriefRecords()
export class BillingRunsController {
  constructor(
    private readonly rentBilling: RentBillingService,
    private readonly associationDuesBilling: AssociationDuesBillingService,
    private readonly lateFeePosting: LateFeePostingService,
    private readonly utilityRuns: UtilityRunsService,
    private readonly tenantPrisma: TenantPrismaService,
    private readonly propertyScope: PropertyScopeService,
  ) {}

  /** How many rent bills `POST bills/rent-run` would create now, for the caller's properties. Creates nothing. */
  @Get('bills/rent-run/preview')
  @RequirePermission('bills:manage')
  async previewRentBilling(): Promise<RentRunPreview> {
    return this.rentBilling.previewForOrganization(
      this.tenantPrisma.organizationId,
      await this.propertyScope.resolve(),
    );
  }

  /** Bills the caller's properties only; the nightly run covers every property. */
  @Post('bills/rent-run')
  @RequirePermission('bills:manage')
  async runRentBilling(): Promise<RentRunResult> {
    return this.rentBilling.runForOrganization(this.tenantPrisma.organizationId, await this.propertyScope.resolve());
  }

  /** How many dues bills `POST bills/dues-run` would create now, for the caller's properties. Creates nothing. */
  @Get('bills/dues-run/preview')
  @RequirePermission('bills:manage')
  async previewAssociationDuesBilling(): Promise<AssociationDuesRunPreview> {
    return this.associationDuesBilling.previewForOrganization(
      this.tenantPrisma.organizationId,
      await this.propertyScope.resolve(),
    );
  }

  /** Bills condo owners in the caller's properties; the nightly run covers every property. */
  @Post('bills/dues-run')
  @RequirePermission('bills:manage')
  async runAssociationDuesBilling(): Promise<AssociationDuesRunResult> {
    return this.associationDuesBilling.runForOrganization(
      this.tenantPrisma.organizationId,
      await this.propertyScope.resolve(),
    );
  }

  /** Posts the caller's properties' late fees only; the nightly run covers every property. */
  @Post('bills/late-fee-run')
  @RequirePermission('bills:manage')
  async runLateFeeBilling(): Promise<LateFeeRunResult> {
    return this.lateFeePosting.runForOrganization(this.tenantPrisma.organizationId, await this.propertyScope.resolve());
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
