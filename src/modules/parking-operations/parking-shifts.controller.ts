import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import { AllowAudience } from '../../core/auth/allow-audience.decorator';
import type { PaymentDestinationSummary } from '../payment-destinations/payment-destinations.service';
import { ChangesBriefRecords } from '../morning-briefs/schedule/changes-brief-records.decorator';
import { DeclareParkingShiftDTO } from './dto/declare-parking-shift.dto';
import { OpenParkingShiftDTO } from './dto/open-parking-shift.dto';
import {
  ParkingShiftResponse,
  ParkingShiftSummary,
  ParkingShiftsService,
} from './parking-shifts.service';

@Controller('parking')
@ChangesBriefRecords()
@AllowAudience('parking')
export class ParkingShiftsController {
  constructor(private readonly shifts: ParkingShiftsService) {}

  @Post('shifts')
  async openShift(
    @Body() body: OpenParkingShiftDTO,
    @Session() session: UserSession,
  ): Promise<ParkingShiftResponse> {
    return this.shifts.openShift(body, session.user.id);
  }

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

  @Get('shifts/:id/payment-destinations')
  async getPaymentDestinations(
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
  ): Promise<PaymentDestinationSummary[]> {
    return this.shifts.getPaymentDestinations(id, session.user.id);
  }

  @Post('shifts/:id/declare')
  async declareShift(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: DeclareParkingShiftDTO,
    @Session() session: UserSession,
  ): Promise<ParkingShiftResponse> {
    return this.shifts.declareShift(id, body, session.user.id);
  }
}
