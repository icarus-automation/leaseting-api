import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';

import { OrgRoles } from '@thallesp/nestjs-better-auth';

import { CreateUnitDTO } from './dto/create-unit.dto';
import { FilterUnitsDTO } from './dto/filter-units.dto';
import { UpdateUnitDTO } from './dto/update-unit.dto';
import { UnitDetail, UnitPickerItem, UnitResponse, UnitsService } from './units.service';

// Creation nests under the owning floor; single-unit operations are flat
// (org scoping + RLS already bound the rows to the caller's tenant).
@Controller()
@OrgRoles(['owner', 'admin', 'member'])
export class UnitsController {
  constructor(private readonly unitsService: UnitsService) {}

  @Post('floors/:floorId/units')
  async createUnit(
    @Param('floorId', ParseUUIDPipe) floorId: string,
    @Body() body: CreateUnitDTO,
  ): Promise<UnitResponse> {
    return this.unitsService.createUnit(floorId, body);
  }

  // Cross-property picker rows (e.g. ?occupancy=VACANT for the onboarding wizard).
  @Get('units')
  async getAllUnits(@Query() query: FilterUnitsDTO): Promise<UnitPickerItem[]> {
    return this.unitsService.getAllUnits(query);
  }

  @Get('units/:id')
  async getUnit(@Param('id', ParseUUIDPipe) id: string): Promise<UnitDetail> {
    return this.unitsService.getUnit(id);
  }

  @Patch('units/:id')
  async updateUnit(@Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateUnitDTO): Promise<UnitResponse> {
    return this.unitsService.updateUnit(id, body);
  }

  @Delete('units/:id')
  async archiveUnit(@Param('id', ParseUUIDPipe) id: string): Promise<UnitResponse> {
    return this.unitsService.archiveUnit(id);
  }
}
