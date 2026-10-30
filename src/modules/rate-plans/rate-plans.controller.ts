import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';

import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { CreateRatePlanDTO } from './dto/create-rate-plan.dto';
import { UpdateRatePlanDTO } from './dto/update-rate-plan.dto';
import { RatePlanResponse, RatePlansService } from './rate-plans.service';

@Controller('rate-plans')
export class RatePlansController {
  constructor(private readonly ratePlansService: RatePlansService) {}

  @Post()
  @RequirePermission('parking_setup:manage')
  async createRatePlan(@Body() body: CreateRatePlanDTO): Promise<RatePlanResponse> {
    return this.ratePlansService.createRatePlan(body);
  }

  @Get()
  @RequirePermission('parking:view')
  async getAllRatePlans(): Promise<RatePlanResponse[]> {
    return this.ratePlansService.getAllRatePlans();
  }

  @Patch(':id')
  @RequirePermission('parking_setup:manage')
  async updateRatePlan(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateRatePlanDTO,
  ): Promise<RatePlanResponse> {
    return this.ratePlansService.updateRatePlan(id, body);
  }

  @Delete(':id')
  @RequirePermission('parking_setup:manage')
  async archiveRatePlan(@Param('id', ParseUUIDPipe) id: string): Promise<RatePlanResponse> {
    return this.ratePlansService.archiveRatePlan(id);
  }

  @Post(':id/restore')
  @RequirePermission('parking_setup:manage')
  async restoreRatePlan(@Param('id', ParseUUIDPipe) id: string): Promise<RatePlanResponse> {
    return this.ratePlansService.restoreRatePlan(id);
  }
}
