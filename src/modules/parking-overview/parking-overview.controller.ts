import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { FilterParkingOverviewSessionsDTO } from './dto/filter-parking-overview-sessions.dto';
import { FilterParkingOverviewShiftsDTO } from './dto/filter-parking-overview-shifts.dto';
import { FilterParkingRevenueTrendsDTO } from './dto/filter-parking-revenue-trends.dto';
import { ParkingOverviewScopeDTO } from './dto/parking-overview-scope.dto';
import { VoidParkingSessionDTO } from './dto/void-parking-session.dto';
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

  @Post('shifts/:id/confirm')
  @RequirePermission('parking:confirm_shift')
  async confirmShift(
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
  ): Promise<ParkingOverviewShiftResponse> {
    return this.overview.confirmShift(id, session.user.id);
  }
}
