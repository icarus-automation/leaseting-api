import { Controller, Get, Query } from '@nestjs/common';

import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { DelinquencyService } from './delinquency.service';
import { DelinquencyReport } from './delinquency.util';
import { ArAgingQueryDTO } from './dto/ar-aging-query.dto';
import { CollectionsQueryDTO } from './dto/collections-query.dto';
import { DelinquencyQueryDTO } from './dto/delinquency-query.dto';
import { ActivePassesQueryDTO, UnpaidPassBillsQueryDTO } from './dto/parking-pass-report-query.dto';
import { ParkingReportQueryDTO } from './dto/parking-report-query.dto';
import { RevenueByResidentQueryDTO } from './dto/revenue-by-resident-query.dto';
import { ParkingPassReportsService } from './parking-pass-reports.service';
import {
  ActivePassesReport,
  ParkingPassPaymentsReport,
  UnpaidPassBillsReport,
} from './parking-pass-reports.util';
import { ParkingReportsService } from './parking-reports.service';
import {
  ParkingRevenueReport,
  ParkingVoidReport,
  ShiftCashVarianceReport,
} from './parking-reports.util';
import { ReceivablesService } from './receivables.service';
import { ArAgingDetail, ArAgingSummary } from './receivables.util';
import { AgingBucket, CollectionsMonth, PropertyOccupancy, ReportsService } from './reports.service';
import { RevenueByResidentReport } from './revenue-by-resident.util';

@Controller('reports')
export class ReportsController {
  constructor(
    private readonly reportsService: ReportsService,
    private readonly receivables: ReceivablesService,
    private readonly delinquency: DelinquencyService,
    private readonly parking: ParkingReportsService,
    private readonly parkingPasses: ParkingPassReportsService,
  ) {}

  @Get('collections')
  @RequirePermission('reports:view_collections')
  async getCollections(@Query() query: CollectionsQueryDTO): Promise<CollectionsMonth[]> {
    return this.reportsService.getCollections(query);
  }

  @Get('aging')
  @RequirePermission('reports:view_aging')
  async getAging(): Promise<AgingBucket[]> {
    return this.reportsService.getAging();
  }

  @Get('occupancy')
  @RequirePermission('reports:view_occupancy')
  async getOccupancy(): Promise<PropertyOccupancy[]> {
    return this.reportsService.getOccupancy();
  }

  @Get('revenue-by-resident')
  @RequirePermission('reports:view_revenue')
  async getRevenueByResident(@Query() query: RevenueByResidentQueryDTO): Promise<RevenueByResidentReport> {
    return this.reportsService.getRevenueByResident(query);
  }

  @Get('ar-aging/summary')
  @RequirePermission('reports:view_aging')
  async getArAgingSummary(@Query() query: ArAgingQueryDTO): Promise<ArAgingSummary> {
    return this.receivables.getSummary(query);
  }

  @Get('ar-aging/detail')
  @RequirePermission('reports:view_aging')
  async getArAgingDetail(@Query() query: ArAgingQueryDTO): Promise<ArAgingDetail> {
    return this.receivables.getDetail(query);
  }

  @Get('delinquency')
  @RequirePermission('reports:view_delinquency')
  async getDelinquency(@Query() query: DelinquencyQueryDTO): Promise<DelinquencyReport> {
    return this.delinquency.getReport(query);
  }

  @Get('parking/revenue')
  @RequirePermission('reports:view_parking')
  async getParkingRevenue(@Query() query: ParkingReportQueryDTO): Promise<ParkingRevenueReport> {
    return this.parking.getRevenue(query);
  }

  @Get('parking/shift-cash')
  @RequirePermission('reports:view_parking')
  async getParkingShiftCash(
    @Query() query: ParkingReportQueryDTO,
  ): Promise<ShiftCashVarianceReport> {
    return this.parking.getShiftCashVariance(query);
  }

  @Get('parking/voids')
  @RequirePermission('reports:view_parking')
  async getParkingVoids(@Query() query: ParkingReportQueryDTO): Promise<ParkingVoidReport> {
    return this.parking.getVoids(query);
  }

  @Get('parking/passes')
  @RequirePermission('reports:view_parking')
  async getActiveParkingPasses(@Query() query: ActivePassesQueryDTO): Promise<ActivePassesReport> {
    return this.parkingPasses.getActivePasses(query);
  }

  @Get('parking/pass-payments')
  @RequirePermission('reports:view_parking')
  async getParkingPassPayments(@Query() query: ParkingReportQueryDTO): Promise<ParkingPassPaymentsReport> {
    return this.parkingPasses.getPassPayments(query);
  }

  @Get('parking/pass-bills')
  @RequirePermission('reports:view_parking')
  async getUnpaidParkingPassBills(@Query() query: UnpaidPassBillsQueryDTO): Promise<UnpaidPassBillsReport> {
    return this.parkingPasses.getUnpaidPassBills(query);
  }
}
