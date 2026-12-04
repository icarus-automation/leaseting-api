import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { toAuditActor } from '../members/member-records';
import { CreateRatePlanDTO } from './dto/create-rate-plan.dto';
import { UpdateRatePlanDTO } from './dto/update-rate-plan.dto';
import { RatePlanResponse, RatePlansService } from './rate-plans.service';

@Controller('rate-plans')
export class RatePlansController {
  constructor(private readonly ratePlansService: RatePlansService) {}

  @Post()
  @RequirePermission('parking_rates:manage')
  async createRatePlan(
    @Body() body: CreateRatePlanDTO,
    @Session() session: UserSession,
  ): Promise<RatePlanResponse> {
    return this.ratePlansService.createRatePlan(body, toAuditActor(session));
  }

  @Get()
  @RequirePermission('parking:view')
  async getAllRatePlans(): Promise<RatePlanResponse[]> {
    return this.ratePlansService.getAllRatePlans();
  }

  @Patch(':id')
  @RequirePermission('parking_rates:manage')
  async updateRatePlan(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateRatePlanDTO,
    @Session() session: UserSession,
  ): Promise<RatePlanResponse> {
    return this.ratePlansService.updateRatePlan(id, body, toAuditActor(session));
  }

  @Delete(':id')
  @RequirePermission('parking_rates:manage')
  async archiveRatePlan(
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
  ): Promise<RatePlanResponse> {
    return this.ratePlansService.archiveRatePlan(id, toAuditActor(session));
  }

  @Post(':id/restore')
  @RequirePermission('parking_rates:manage')
  async restoreRatePlan(@Param('id', ParseUUIDPipe) id: string): Promise<RatePlanResponse> {
    return this.ratePlansService.restoreRatePlan(id);
  }

  /** `DELETE :id` archives. This deletes for good, and only a plan no stay was priced with. */
  @Delete(':id/permanent')
  @RequirePermission('parking_rates:manage')
  async deleteRatePlan(
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
  ): Promise<{ id: string }> {
    return this.ratePlansService.deleteRatePlan(id, toAuditActor(session));
  }
}
