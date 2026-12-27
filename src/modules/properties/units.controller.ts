import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { toAuditActor } from '../members/member-records';
import { ChangesBriefRecords } from '../morning-briefs/schedule/changes-brief-records.decorator';
import { CreateUnitDTO } from './dto/create-unit.dto';
import { FilterUnitsDTO } from './dto/filter-units.dto';
import { UpdateUnitDTO } from './dto/update-unit.dto';
import { UnitDetail, UnitPickerItem, UnitResponse, UnitsService } from './units.service';

@Controller()
@ChangesBriefRecords()
export class UnitsController {
  constructor(private readonly unitsService: UnitsService) {}

  @Post('floors/:floorId/units')
  @RequirePermission('units:manage')
  async createUnit(
    @Param('floorId', ParseUUIDPipe) floorId: string,
    @Body() body: CreateUnitDTO,
    @Session() session: UserSession,
  ): Promise<UnitResponse> {
    return this.unitsService.createUnit(floorId, body, toAuditActor(session));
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
  async updateUnit(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateUnitDTO,
    @Session() session: UserSession,
  ): Promise<UnitResponse> {
    return this.unitsService.updateUnit(id, body, toAuditActor(session));
  }

  @Delete('units/:id')
  @RequirePermission('units:manage')
  async archiveUnit(
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
  ): Promise<UnitResponse> {
    return this.unitsService.archiveUnit(id, toAuditActor(session));
  }

  @Post('units/:id/restore')
  @RequirePermission('units:manage')
  async restoreUnit(
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
  ): Promise<UnitResponse> {
    return this.unitsService.restoreUnit(id, toAuditActor(session));
  }
}
