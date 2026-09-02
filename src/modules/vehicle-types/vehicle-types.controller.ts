import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';

import { OrgRoles } from '@thallesp/nestjs-better-auth';

import { CreateVehicleTypeDTO } from './dto/create-vehicle-type.dto';
import { UpdateVehicleTypeDTO } from './dto/update-vehicle-type.dto';
import { VehicleTypeResponse, VehicleTypesService } from './vehicle-types.service';

@Controller('vehicle-types')
@OrgRoles(['owner', 'admin', 'member'])
export class VehicleTypesController {
  constructor(private readonly vehicleTypesService: VehicleTypesService) {}

  @Post()
  async createVehicleType(@Body() body: CreateVehicleTypeDTO): Promise<VehicleTypeResponse> {
    return this.vehicleTypesService.createVehicleType(body);
  }

  @Get()
  async getAllVehicleTypes(): Promise<VehicleTypeResponse[]> {
    return this.vehicleTypesService.getAllVehicleTypes();
  }

  @Patch(':id')
  async updateVehicleType(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateVehicleTypeDTO,
  ): Promise<VehicleTypeResponse> {
    return this.vehicleTypesService.updateVehicleType(id, body);
  }

  @Delete(':id')
  async archiveVehicleType(@Param('id', ParseUUIDPipe) id: string): Promise<VehicleTypeResponse> {
    return this.vehicleTypesService.archiveVehicleType(id);
  }

  @Post(':id/restore')
  async restoreVehicleType(@Param('id', ParseUUIDPipe) id: string): Promise<VehicleTypeResponse> {
    return this.vehicleTypesService.restoreVehicleType(id);
  }
}
