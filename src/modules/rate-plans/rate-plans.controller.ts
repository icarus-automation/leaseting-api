import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';

import { OrgRoles } from '@thallesp/nestjs-better-auth';

import { CreateRatePlanDTO } from './dto/create-rate-plan.dto';
import { UpdateRatePlanDTO } from './dto/update-rate-plan.dto';
import { RatePlanResponse, RatePlansService } from './rate-plans.service';

@Controller('rate-plans')
@OrgRoles(['owner', 'admin', 'member'])
export class RatePlansController {
  constructor(private readonly ratePlansService: RatePlansService) {}

  @Post()
  async createRatePlan(@Body() body: CreateRatePlanDTO): Promise<RatePlanResponse> {
    return this.ratePlansService.createRatePlan(body);
  }

  @Get()
  async getAllRatePlans(): Promise<RatePlanResponse[]> {
    return this.ratePlansService.getAllRatePlans();
  }

  @Patch(':id')
  async updateRatePlan(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateRatePlanDTO,
  ): Promise<RatePlanResponse> {
    return this.ratePlansService.updateRatePlan(id, body);
  }

  @Delete(':id')
  async archiveRatePlan(@Param('id', ParseUUIDPipe) id: string): Promise<RatePlanResponse> {
    return this.ratePlansService.archiveRatePlan(id);
  }

  @Post(':id/restore')
  async restoreRatePlan(@Param('id', ParseUUIDPipe) id: string): Promise<RatePlanResponse> {
    return this.ratePlansService.restoreRatePlan(id);
  }
}
