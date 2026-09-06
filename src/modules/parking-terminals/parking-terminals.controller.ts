import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { OrgRoles } from '@thallesp/nestjs-better-auth';

import { CreateParkingTerminalDTO } from './dto/create-parking-terminal.dto';
import { FilterParkingTerminalsDTO } from './dto/filter-parking-terminals.dto';
import { UpdateParkingTerminalDTO } from './dto/update-parking-terminal.dto';
import { ParkingTerminalResponse, ParkingTerminalsService } from './parking-terminals.service';

@Controller('parking-terminals')
@OrgRoles(['owner', 'admin', 'member'])
export class ParkingTerminalsController {
  constructor(private readonly parkingTerminalsService: ParkingTerminalsService) {}

  @Post()
  async createParkingTerminal(@Body() body: CreateParkingTerminalDTO): Promise<ParkingTerminalResponse> {
    return this.parkingTerminalsService.createParkingTerminal(body);
  }

  @Get()
  async getAllParkingTerminals(
    @Query() query: FilterParkingTerminalsDTO,
  ): Promise<ParkingTerminalResponse[]> {
    return this.parkingTerminalsService.getAllParkingTerminals(query);
  }

  @Patch(':id')
  async updateParkingTerminal(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateParkingTerminalDTO,
  ): Promise<ParkingTerminalResponse> {
    return this.parkingTerminalsService.updateParkingTerminal(id, body);
  }

  @Delete(':id')
  async deleteParkingTerminal(@Param('id', ParseUUIDPipe) id: string): Promise<ParkingTerminalResponse> {
    return this.parkingTerminalsService.deleteParkingTerminal(id);
  }
}
