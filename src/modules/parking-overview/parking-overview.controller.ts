import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { OrgRoles, Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import { FilterParkingOverviewSessionsDTO } from './dto/filter-parking-overview-sessions.dto';
import { FilterParkingOverviewShiftsDTO } from './dto/filter-parking-overview-shifts.dto';
import { ParkingOverviewScopeDTO } from './dto/parking-overview-scope.dto';
import { VoidParkingSessionDTO } from './dto/void-parking-session.dto';
import {
  ParkingOverviewSessionResponse,
  ParkingOverviewShiftResponse,
  ParkingOverviewService,
  ParkingOverviewSummary,
} from './parking-overview.service';

/**
 * The staff counterpart to `/parking` (Phase 2A, parking audience only).
 *
 * Same two tables, opposite audience and opposite verbs. The handheld opens
 * stays and takes money; the web client reads the floor, strikes off a wrong
 * entry, and signs off a guard's till. Neither controller can do the other's
 * job, which is why the contracts are separate rather than one route set with
 * a role check inside.
 *
 * Nothing here opts a dedicated app audience in, which is what keeps a handheld
 * session out: `AudienceGuard` default-denies the parking and tenant audiences
 * from staff endpoints, so such a session is turned away before a void or a
 * confirmation can be written.
 */
@Controller('parking-overview')
@OrgRoles(['owner', 'admin', 'member'])
export class ParkingOverviewController {
  constructor(private readonly overview: ParkingOverviewService) {}

  @Get('summary')
  async getSummary(@Query() query: ParkingOverviewScopeDTO): Promise<ParkingOverviewSummary> {
    return this.overview.getSummary(query);
  }

  @Get('sessions')
  async getSessions(
    @Query() query: FilterParkingOverviewSessionsDTO,
  ): Promise<ParkingOverviewSessionResponse[]> {
    return this.overview.getSessions(query);
  }

  /**
   * Owner and admin only, like every other correction that moves money. A
   * void takes an expected collection off the shift it was going to land on.
   */
  @Post('sessions/:id/void')
  @OrgRoles(['owner', 'admin'])
  async voidSession(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: VoidParkingSessionDTO,
    @Session() session: UserSession,
  ): Promise<ParkingOverviewSessionResponse> {
    return this.overview.voidSession(id, body, session.user.id);
  }

  @Get('shifts')
  async getShifts(
    @Query() query: FilterParkingOverviewShiftsDTO,
  ): Promise<ParkingOverviewShiftResponse[]> {
    return this.overview.getShifts(query);
  }

  @Post('shifts/:id/confirm')
  @OrgRoles(['owner', 'admin'])
  async confirmShift(
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
  ): Promise<ParkingOverviewShiftResponse> {
    return this.overview.confirmShift(id, session.user.id);
  }
}
