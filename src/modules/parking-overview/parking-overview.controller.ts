import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { toAuditActor } from '../members/member-records';
import { FilterParkingOverviewSessionsDTO } from './dto/filter-parking-overview-sessions.dto';
import { FilterParkingOverviewShiftsDTO } from './dto/filter-parking-overview-shifts.dto';
import { FilterParkingPeakHoursDTO } from './dto/filter-parking-peak-hours.dto';
import { FilterParkingRevenueTrendsDTO } from './dto/filter-parking-revenue-trends.dto';
import { ParkingOverviewScopeDTO } from './dto/parking-overview-scope.dto';
import { VerifyParkingShiftDTO } from './dto/verify-parking-shift.dto';
import { VoidParkingSessionDTO } from './dto/void-parking-session.dto';
import { ParkingPeakHours } from './parking-peak-hours.util';
import { ParkingRevenueTrends } from './parking-revenue-trends.util';
import {
  ParkingOverviewSessionResponse,
  ParkingOverviewShiftResponse,
  ParkingOverviewService,
  ParkingOverviewSummary,
} from './parking-overview.service';

@Controller('parking-overview')
export class ParkingOverviewController {
  constructor(private readonly overview: ParkingOverviewService) {}

  @Get('summary')
  @RequirePermission('parking:view')
  async getSummary(@Query() query: ParkingOverviewScopeDTO): Promise<ParkingOverviewSummary> {
    return this.overview.getSummary(query);
  }

  @Get('revenue-trends')
  @RequirePermission('parking:view')
  async getRevenueTrends(@Query() query: FilterParkingRevenueTrendsDTO): Promise<ParkingRevenueTrends> {
    return this.overview.getRevenueTrends(query);
  }

  /** Busiest arrival and exit hours, over the same window revenue trends gives this query. */
  @Get('peak-hours')
  @RequirePermission('parking:view')
  async getPeakHours(@Query() query: FilterParkingPeakHoursDTO): Promise<ParkingPeakHours> {
    return this.overview.getPeakHours(query);
  }

  @Get('sessions')
  @RequirePermission('parking:view')
  async getSessions(
    @Query() query: FilterParkingOverviewSessionsDTO,
  ): Promise<ParkingOverviewSessionResponse[]> {
    return this.overview.getSessions(query);
  }

  @Post('sessions/:id/void')
  @RequirePermission('parking:void')
  async voidSession(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: VoidParkingSessionDTO,
    @Session() session: UserSession,
  ): Promise<ParkingOverviewSessionResponse> {
    return this.overview.voidSession(id, body, session.user.id);
  }

  @Get('shifts')
  @RequirePermission('parking:view')
  async getShifts(
    @Query() query: FilterParkingOverviewShiftsDTO,
  ): Promise<ParkingOverviewShiftResponse[]> {
    return this.overview.getShifts(query);
  }

  /** Replaces the blind confirm: the supervisor records the cash they actually received. */
  @Post('shifts/:id/verify')
  @RequirePermission('parking_shifts:verify')
  async verifyShift(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: VerifyParkingShiftDTO,
    @Session() session: UserSession,
  ): Promise<ParkingOverviewShiftResponse> {
    return this.overview.verifyShift(id, body, toAuditActor(session));
  }
}
