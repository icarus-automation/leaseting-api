import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { OrgRoles } from '@thallesp/nestjs-better-auth';

import { CreateParkingAttendantDTO } from './dto/create-parking-attendant.dto';
import { SetParkingAttendantPasswordDTO } from './dto/set-parking-attendant-password.dto';
import { ParkingAttendantResponse, ParkingAttendantsService } from './parking-attendants.service';

// Owner and admin only: these endpoints mint and reset login credentials, which
// is the same authority as the financial mutations, not ordinary staff work.
@Controller('parking-attendants')
@OrgRoles(['owner', 'admin'])
export class ParkingAttendantsController {
  constructor(private readonly parkingAttendantsService: ParkingAttendantsService) {}

  @Get()
  getAllParkingAttendants(): Promise<ParkingAttendantResponse[]> {
    return this.parkingAttendantsService.getAllParkingAttendants();
  }

  @Post()
  createParkingAttendant(@Body() body: CreateParkingAttendantDTO): Promise<ParkingAttendantResponse> {
    return this.parkingAttendantsService.createParkingAttendant(body);
  }

  @Post(':id/password')
  setPassword(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SetParkingAttendantPasswordDTO,
  ): Promise<ParkingAttendantResponse> {
    return this.parkingAttendantsService.setPassword(id, body);
  }

  @Post(':id/disable')
  disableParkingAttendant(@Param('id', ParseUUIDPipe) id: string): Promise<ParkingAttendantResponse> {
    return this.parkingAttendantsService.disableParkingAttendant(id);
  }

  @Post(':id/enable')
  enableParkingAttendant(@Param('id', ParseUUIDPipe) id: string): Promise<ParkingAttendantResponse> {
    return this.parkingAttendantsService.enableParkingAttendant(id);
  }
}
