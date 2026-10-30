import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';

import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { CreateUnitDTO } from './dto/create-unit.dto';
import { FilterUnitsDTO } from './dto/filter-units.dto';
import { UpdateUnitDTO } from './dto/update-unit.dto';
import { UnitDetail, UnitPickerItem, UnitResponse, UnitsService } from './units.service';

@Controller()
export class UnitsController {
  constructor(private readonly unitsService: UnitsService) {}

  @Post('floors/:floorId/units')
  @RequirePermission('units:manage')
  async createUnit(
    @Param('floorId', ParseUUIDPipe) floorId: string,
    @Body() body: CreateUnitDTO,
  ): Promise<UnitResponse> {
    return this.unitsService.createUnit(floorId, body);
  }

  @Get('units')
  @RequirePermission('units:view')
  async getAllUnits(@Query() query: FilterUnitsDTO): Promise<UnitPickerItem[]> {
    return this.unitsService.getAllUnits(query);
  }

  @Get('units/:id')
  @RequirePermission('units:view')
  async getUnit(@Param('id', ParseUUIDPipe) id: string): Promise<UnitDetail> {
    return this.unitsService.getUnit(id);
  }

  @Patch('units/:id')
  @RequirePermission('units:manage')
  async updateUnit(@Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateUnitDTO): Promise<UnitResponse> {
    return this.unitsService.updateUnit(id, body);
  }

  @Delete('units/:id')
  @RequirePermission('units:manage')
  async archiveUnit(@Param('id', ParseUUIDPipe) id: string): Promise<UnitResponse> {
    return this.unitsService.archiveUnit(id);
  }
}
