import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { SetPropertyAccessDTO } from '../members/dto/set-property-access.dto';
import { toAuditActor } from '../members/member-records';
import { PropertyAccessResponse } from '../members/property-access';
import { CreateParkingAttendantDTO } from './dto/create-parking-attendant.dto';
import { SetParkingAttendantPermissionsDTO } from './dto/set-parking-attendant-permissions.dto';
import { SetParkingAttendantPasswordDTO } from './dto/set-parking-attendant-password.dto';
import { ParkingAttendantResponse, ParkingAttendantsService } from './parking-attendants.service';

/** `:id` is the attendant's user id (`Member.userId` on `GET /members`). */
@Controller('parking-attendants')
export class ParkingAttendantsController {
  constructor(private readonly parkingAttendantsService: ParkingAttendantsService) {}

  @Get()
  @RequirePermission('parking_attendants:manage')
  async getAllParkingAttendants(): Promise<ParkingAttendantResponse[]> {
    return this.parkingAttendantsService.getAllParkingAttendants();
  }

  @Post()
  @RequirePermission('parking_attendants:manage')
  async createParkingAttendant(
    @Body() body: CreateParkingAttendantDTO,
    @Session() session: UserSession,
  ): Promise<ParkingAttendantResponse> {
    return this.parkingAttendantsService.createParkingAttendant(toAuditActor(session), body);
  }

  @Get(':id/property-access')
  @RequirePermission('parking_attendants:manage')
  async getAttendantPropertyAccess(@Param('id', ParseUUIDPipe) id: string): Promise<PropertyAccessResponse> {
    return this.parkingAttendantsService.getAttendantPropertyAccess(id);
  }

  @Put(':id/property-access')
  @RequirePermission('parking_attendants:manage')
  async setAttendantPropertyAccess(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SetPropertyAccessDTO,
    @Session() session: UserSession,
  ): Promise<ParkingAttendantResponse> {
    return this.parkingAttendantsService.setAttendantPropertyAccess(toAuditActor(session), id, body);
  }

  /** Nobody gives a permission they don't hold, so the one code an attendant takes is required here too. */
  @Put(':id/permissions')
  @RequirePermission('parking_attendants:manage', 'parking_passes:administer')
  async setAttendantPermissions(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SetParkingAttendantPermissionsDTO,
    @Session() session: UserSession,
  ): Promise<ParkingAttendantResponse> {
    return this.parkingAttendantsService.setAttendantPermissions(toAuditActor(session), id, body);
  }

  @Post(':id/password')
  @RequirePermission('parking_attendants:manage')
  async setPassword(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SetParkingAttendantPasswordDTO,
  ): Promise<ParkingAttendantResponse> {
    return this.parkingAttendantsService.setPassword(id, body);
  }

  @Post(':id/disable')
  @RequirePermission('parking_attendants:manage')
  async disableParkingAttendant(@Param('id', ParseUUIDPipe) id: string): Promise<ParkingAttendantResponse> {
    return this.parkingAttendantsService.disableParkingAttendant(id);
  }

  @Post(':id/enable')
  @RequirePermission('parking_attendants:manage')
  async enableParkingAttendant(@Param('id', ParseUUIDPipe) id: string): Promise<ParkingAttendantResponse> {
    return this.parkingAttendantsService.enableParkingAttendant(id);
  }
}
