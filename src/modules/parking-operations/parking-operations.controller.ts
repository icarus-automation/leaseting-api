import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import { AllowAudience } from '../../core/auth/allow-audience.decorator';
import { CreateParkingSessionDTO } from './dto/create-parking-session.dto';
import { DeclareParkingShiftDTO } from './dto/declare-parking-shift.dto';
import { ExitParkingSessionDTO } from './dto/exit-parking-session.dto';
import { FilterParkingSessionsDTO } from './dto/filter-parking-sessions.dto';
import { OpenParkingShiftDTO } from './dto/open-parking-shift.dto';
import { PreviewParkingFeeDTO } from './dto/preview-parking-fee.dto';
import {
  ParkingFeeQuote,
  ParkingSessionResponse,
  ParkingSessionsService,
} from './parking-sessions.service';
import {
  ParkingShiftResponse,
  ParkingShiftSummary,
  ParkingShiftsService,
} from './parking-shifts.service';

/**
 * The gate loop the H10S handheld drives: open a shift, print a stub on entry,
 * price and collect on exit, declare the cash at the end.
 *
 * Every route opts the `parking` audience in past `AudienceGuard`'s
 * default-deny, the same way `/parking/catalog` does. Nothing here is reachable
 * from the staff web client; the admin side of parking (voiding a collected
 * exit, confirming a declared shift) is Phase 2B and lives on staff routes.
 *
 * The attendant is always taken from the session, never from a body or a query,
 * so a handheld can only act as whoever is signed in on it.
 */
@Controller('parking')
@AllowAudience('parking')
export class ParkingOperationsController {
  constructor(
    private readonly shifts: ParkingShiftsService,
    private readonly sessions: ParkingSessionsService,
  ) {}

  @Post('shifts')
  async openShift(
    @Body() body: OpenParkingShiftDTO,
    @Session() session: UserSession,
  ): Promise<ParkingShiftResponse> {
    return this.shifts.openShift(body, session.user.id);
  }

  /** Null when the guard has not opened one yet — the state right after sign-in. */
  @Get('shifts/current')
  async getCurrentShift(@Session() session: UserSession): Promise<ParkingShiftResponse | null> {
    return this.shifts.getCurrentShift(session.user.id);
  }

  @Get('shifts/:id/summary')
  async getShiftSummary(
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
  ): Promise<ParkingShiftSummary> {
    return this.shifts.getShiftSummary(id, session.user.id);
  }

  @Post('shifts/:id/declare')
  async declareShift(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: DeclareParkingShiftDTO,
    @Session() session: UserSession,
  ): Promise<ParkingShiftResponse> {
    return this.shifts.declareShift(id, body, session.user.id);
  }

  @Post('sessions')
  async openSession(
    @Body() body: CreateParkingSessionDTO,
    @Session() session: UserSession,
  ): Promise<ParkingSessionResponse> {
    return this.sessions.openSession(body, session.user.id);
  }

  @Get('sessions')
  async getSessions(
    @Query() query: FilterParkingSessionsDTO,
  ): Promise<ParkingSessionResponse[]> {
    return this.sessions.getSessions(query);
  }

  /**
   * Not `:id`-shaped on purpose: the stub carries a short code, not the UUID,
   * and this route is what a scan or a typed code resolves through.
   */
  @Get('sessions/by-code/:code')
  async getSessionByTicketCode(@Param('code') code: string): Promise<ParkingSessionResponse> {
    return this.sessions.getSessionByTicketCode(code);
  }

  @Get('sessions/:id/fee-preview')
  async previewFee(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: PreviewParkingFeeDTO,
  ): Promise<ParkingFeeQuote> {
    return this.sessions.previewFee(id, query);
  }

  @Post('sessions/:id/exit')
  async payExit(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ExitParkingSessionDTO,
    @Session() session: UserSession,
  ): Promise<ParkingSessionResponse> {
    return this.sessions.payExit(id, body, session.user.id);
  }
}
