import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';

import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { CreateVehicleTypeDTO } from './dto/create-vehicle-type.dto';
import { UpdateVehicleTypeDTO } from './dto/update-vehicle-type.dto';
import { VehicleTypeResponse, VehicleTypesService } from './vehicle-types.service';

@Controller('vehicle-types')
export class VehicleTypesController {
  constructor(private readonly vehicleTypesService: VehicleTypesService) {}

  @Post()
  @RequirePermission('parking_rates:manage')
  async createVehicleType(@Body() body: CreateVehicleTypeDTO): Promise<VehicleTypeResponse> {
    return this.vehicleTypesService.createVehicleType(body);
  }

  @Get()
  @RequirePermission('parking:view')
  async getAllVehicleTypes(): Promise<VehicleTypeResponse[]> {
    return this.vehicleTypesService.getAllVehicleTypes();
  }

  @Patch(':id')
  @RequirePermission('parking_rates:manage')
  async updateVehicleType(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateVehicleTypeDTO,
  ): Promise<VehicleTypeResponse> {
    return this.vehicleTypesService.updateVehicleType(id, body);
  }

  @Delete(':id')
  @RequirePermission('parking_rates:manage')
  async archiveVehicleType(@Param('id', ParseUUIDPipe) id: string): Promise<VehicleTypeResponse> {
    return this.vehicleTypesService.archiveVehicleType(id);
  }

  @Post(':id/restore')
  @RequirePermission('parking_rates:manage')
  async restoreVehicleType(@Param('id', ParseUUIDPipe) id: string): Promise<VehicleTypeResponse> {
    return this.vehicleTypesService.restoreVehicleType(id);
  }

  /** `DELETE :id` archives. This deletes for good, and only a type nothing has used. */
  @Delete(':id/permanent')
  @RequirePermission('parking_rates:manage')
  async deleteVehicleType(@Param('id', ParseUUIDPipe) id: string): Promise<{ id: string }> {
    return this.vehicleTypesService.deleteVehicleType(id);
  }
}
