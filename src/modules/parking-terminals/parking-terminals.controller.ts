import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';

import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { ChangesBriefRecords } from '../morning-briefs/schedule/changes-brief-records.decorator';
import { CreateParkingTerminalDTO } from './dto/create-parking-terminal.dto';
import { FilterParkingTerminalsDTO } from './dto/filter-parking-terminals.dto';
import { UpdateParkingTerminalDTO } from './dto/update-parking-terminal.dto';
import { ParkingTerminalResponse, ParkingTerminalsService } from './parking-terminals.service';

@Controller('parking-terminals')
@ChangesBriefRecords()
export class ParkingTerminalsController {
  constructor(private readonly parkingTerminalsService: ParkingTerminalsService) {}

  @Post()
  @RequirePermission('parking_terminals:manage')
  async createParkingTerminal(@Body() body: CreateParkingTerminalDTO): Promise<ParkingTerminalResponse> {
    return this.parkingTerminalsService.createParkingTerminal(body);
  }

  @Get()
  @RequirePermission('parking:view')
  async getAllParkingTerminals(
    @Query() query: FilterParkingTerminalsDTO,
  ): Promise<ParkingTerminalResponse[]> {
    return this.parkingTerminalsService.getAllParkingTerminals(query);
  }

  @Patch(':id')
  @RequirePermission('parking_terminals:manage')
  async updateParkingTerminal(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateParkingTerminalDTO,
  ): Promise<ParkingTerminalResponse> {
    return this.parkingTerminalsService.updateParkingTerminal(id, body);
  }

  @Delete(':id')
  @RequirePermission('parking_terminals:manage')
  async deleteParkingTerminal(@Param('id', ParseUUIDPipe) id: string): Promise<ParkingTerminalResponse> {
    return this.parkingTerminalsService.deleteParkingTerminal(id);
  }
}
