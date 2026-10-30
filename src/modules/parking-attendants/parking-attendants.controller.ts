import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';

import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { CreateParkingAttendantDTO } from './dto/create-parking-attendant.dto';
import { SetParkingAttendantPasswordDTO } from './dto/set-parking-attendant-password.dto';
import { ParkingAttendantResponse, ParkingAttendantsService } from './parking-attendants.service';

@Controller('parking-attendants')
export class ParkingAttendantsController {
  constructor(private readonly parkingAttendantsService: ParkingAttendantsService) {}

  @Get()
  @RequirePermission('parking_attendants:manage')
  getAllParkingAttendants(): Promise<ParkingAttendantResponse[]> {
    return this.parkingAttendantsService.getAllParkingAttendants();
  }

  @Post()
  @RequirePermission('parking_attendants:manage')
  createParkingAttendant(@Body() body: CreateParkingAttendantDTO): Promise<ParkingAttendantResponse> {
    return this.parkingAttendantsService.createParkingAttendant(body);
  }

  @Post(':id/password')
  @RequirePermission('parking_attendants:manage')
  setPassword(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SetParkingAttendantPasswordDTO,
  ): Promise<ParkingAttendantResponse> {
    return this.parkingAttendantsService.setPassword(id, body);
  }

  @Post(':id/disable')
  @RequirePermission('parking_attendants:manage')
  disableParkingAttendant(@Param('id', ParseUUIDPipe) id: string): Promise<ParkingAttendantResponse> {
    return this.parkingAttendantsService.disableParkingAttendant(id);
  }

  @Post(':id/enable')
  @RequirePermission('parking_attendants:manage')
  enableParkingAttendant(@Param('id', ParseUUIDPipe) id: string): Promise<ParkingAttendantResponse> {
    return this.parkingAttendantsService.enableParkingAttendant(id);
  }
}
