import { Controller, Get, Query } from '@nestjs/common';

import { RequirePermission } from '../../../core/auth/require-permission.decorator';
import { KitUsageReport, KitUsageService } from './kit-usage.service';

@Controller()
export class KitUsageController {
  constructor(private readonly kitUsage: KitUsageService) {}

  @Get('kit/usage')
  @RequirePermission('kit:use')
  async getUsage(@Query('days') days?: string): Promise<KitUsageReport> {
    return this.kitUsage.getReport(days ? Number(days) : undefined);
  }
}
