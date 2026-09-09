import { Controller, Get, Query } from '@nestjs/common';

import { OrgRoles } from '@thallesp/nestjs-better-auth';

import { DelinquencyService } from './delinquency.service';
import { DelinquencyReport } from './delinquency.util';
import { ArAgingQueryDTO } from './dto/ar-aging-query.dto';
import { CollectionsQueryDTO } from './dto/collections-query.dto';
import { DelinquencyQueryDTO } from './dto/delinquency-query.dto';
import { ParkingReportQueryDTO } from './dto/parking-report-query.dto';
import { RevenueByTenantQueryDTO } from './dto/revenue-by-tenant-query.dto';
import { ParkingReportsService } from './parking-reports.service';
import {
  ParkingRevenueReport,
  ParkingVoidReport,
  ShiftCashVarianceReport,
} from './parking-reports.util';
import { ReceivablesService } from './receivables.service';
import { ArAgingDetail, ArAgingSummary } from './receivables.util';
import { AgingBucket, CollectionsMonth, PropertyOccupancy, ReportsService } from './reports.service';
import { RevenueByTenantReport } from './revenue-by-tenant.util';

@Controller('reports')
@OrgRoles(['owner', 'admin', 'member'])
export class ReportsController {
  constructor(
    private readonly reportsService: ReportsService,
    private readonly receivables: ReceivablesService,
    private readonly delinquency: DelinquencyService,
    private readonly parking: ParkingReportsService,
  ) {}

  @Get('collections')
  async getCollections(@Query() query: CollectionsQueryDTO): Promise<CollectionsMonth[]> {
    return this.reportsService.getCollections(query);
  }

  @Get('aging')
  async getAging(): Promise<AgingBucket[]> {
    return this.reportsService.getAging();
  }

  @Get('occupancy')
  async getOccupancy(): Promise<PropertyOccupancy[]> {
    return this.reportsService.getOccupancy();
  }

  @Get('revenue-by-tenant')
  async getRevenueByTenant(@Query() query: RevenueByTenantQueryDTO): Promise<RevenueByTenantReport> {
    return this.reportsService.getRevenueByTenant(query);
  }

  @Get('ar-aging/summary')
  async getArAgingSummary(@Query() query: ArAgingQueryDTO): Promise<ArAgingSummary> {
    return this.receivables.getSummary(query);
  }

  @Get('ar-aging/detail')
  async getArAgingDetail(@Query() query: ArAgingQueryDTO): Promise<ArAgingDetail> {
    return this.receivables.getDetail(query);
  }

  @Get('delinquency')
  async getDelinquency(@Query() query: DelinquencyQueryDTO): Promise<DelinquencyReport> {
    return this.delinquency.getReport(query);
  }

  /**
   * The gate-cash reports: the historical read of a floor worked entirely from
   * handhelds. Read-only, all three of them. Correcting a stay or signing off a
   * till lives on `/parking-overview` and stays there.
   */
  @Get('parking/revenue')
  async getParkingRevenue(@Query() query: ParkingReportQueryDTO): Promise<ParkingRevenueReport> {
    return this.parking.getRevenue(query);
  }

  @Get('parking/shift-cash')
  async getParkingShiftCash(
    @Query() query: ParkingReportQueryDTO,
  ): Promise<ShiftCashVarianceReport> {
    return this.parking.getShiftCashVariance(query);
  }

  @Get('parking/voids')
  async getParkingVoids(@Query() query: ParkingReportQueryDTO): Promise<ParkingVoidReport> {
    return this.parking.getVoids(query);
  }
}
