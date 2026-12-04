import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import { AllowAudience } from '../../core/auth/allow-audience.decorator';
import { toAuditActor } from '../members/member-records';
import { CreateParkingSessionDTO } from './dto/create-parking-session.dto';
import { ExitParkingSessionDTO } from './dto/exit-parking-session.dto';
import { FilterParkingSessionsDTO } from './dto/filter-parking-sessions.dto';
import { PreviewParkingFeeDTO } from './dto/preview-parking-fee.dto';
import {
  ParkingFeeQuote,
  ParkingSessionResponse,
  ParkingSessionsService,
} from './parking-sessions.service';

@Controller('parking')
@AllowAudience('parking')
export class ParkingSessionsController {
  constructor(private readonly sessions: ParkingSessionsService) {}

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
    return this.sessions.payExit(id, body, toAuditActor(session));
  }
}
