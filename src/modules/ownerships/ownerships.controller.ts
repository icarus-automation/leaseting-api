import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';

import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { ChangesBriefRecords } from '../morning-briefs/schedule/changes-brief-records.decorator';
import { ResellUnitDTO } from './dto/resell-unit.dto';
import { SellUnitDTO } from './dto/sell-unit.dto';
import { UpdateOwnershipDTO } from './dto/update-ownership.dto';
import { OwnershipResponse, OwnershipsService, ResaleResult } from './ownerships.service';

@Controller()
@ChangesBriefRecords()
export class OwnershipsController {
  constructor(private readonly ownershipsService: OwnershipsService) {}

  @Post('units/:unitId/ownerships')
  @RequirePermission('leases:manage')
  async sellUnit(
    @Param('unitId', ParseUUIDPipe) unitId: string,
    @Body() body: SellUnitDTO,
  ): Promise<OwnershipResponse> {
    return this.ownershipsService.sellUnit(unitId, body);
  }

  @Post('units/:unitId/ownerships/resale')
  @RequirePermission('leases:manage')
  async resellUnit(
    @Param('unitId', ParseUUIDPipe) unitId: string,
    @Body() body: ResellUnitDTO,
  ): Promise<ResaleResult> {
    return this.ownershipsService.resellUnit(unitId, body);
  }

  @Get('units/:unitId/ownerships')
  @RequirePermission('leases:view')
  async listUnitOwnerships(@Param('unitId', ParseUUIDPipe) unitId: string): Promise<OwnershipResponse[]> {
    return this.ownershipsService.listUnitOwnerships(unitId);
  }

  @Patch('ownerships/:id')
  @RequirePermission('leases:manage')
  async updateUnitOwnership(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateOwnershipDTO,
  ): Promise<OwnershipResponse> {
    return this.ownershipsService.updateUnitOwnership(id, body);
  }
}
