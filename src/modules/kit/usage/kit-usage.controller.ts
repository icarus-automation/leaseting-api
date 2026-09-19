import { Controller, Get, Query } from '@nestjs/common';
import { OrgRoles } from '@thallesp/nestjs-better-auth';

import { KitUsageReport, KitUsageService } from './kit-usage.service';

@Controller()
@OrgRoles(['owner', 'admin', 'member'])
export class KitUsageController {
  constructor(private readonly kitUsage: KitUsageService) {}

  @Get('kit/usage')
  async getUsage(@Query('days') days?: string): Promise<KitUsageReport> {
    return this.kitUsage.getReport(days ? Number(days) : undefined);
  }
}
