import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { toAuditActor } from '../members/member-records';
import { ChangesBriefRecords } from '../morning-briefs/schedule/changes-brief-records.decorator';
import { CreateOnboardingDTO } from './dto/create-onboarding.dto';
import { FilterOnboardingsDTO } from './dto/filter-onboardings.dto';
import { UpdateOnboardingStepDTO } from './dto/onboarding-step.dto';
import { OnboardingDetail, OnboardingListItem, OnboardingsService } from './onboardings.service';

@Controller('onboardings')
@ChangesBriefRecords()
export class OnboardingsController {
  constructor(private readonly onboardingsService: OnboardingsService) {}

  @Post()
  @RequirePermission('leases:manage')
  async createOnboarding(@Body() body: CreateOnboardingDTO): Promise<OnboardingDetail> {
    return this.onboardingsService.createOnboarding(body);
  }

  @Get()
  @RequirePermission('leases:view')
  async getAllOnboardings(@Query() query: FilterOnboardingsDTO): Promise<OnboardingListItem[]> {
    return this.onboardingsService.getAllOnboardings(query);
  }

  @Get(':id')
  @RequirePermission('leases:view')
  async getOnboarding(@Param('id', ParseUUIDPipe) id: string): Promise<OnboardingDetail> {
    return this.onboardingsService.getOnboarding(id);
  }

  @Patch(':id/steps/:stepKey')
  @RequirePermission('leases:manage')
  async updateOnboardingStep(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('stepKey') stepKey: string,
    @Body() body: UpdateOnboardingStepDTO,
    @Session() session: UserSession,
  ): Promise<OnboardingDetail> {
    return this.onboardingsService.updateOnboardingStep(id, stepKey, body.data, toAuditActor(session));
  }

  @Post(':id/complete')
  @RequirePermission('leases:manage')
  async completeOnboarding(
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
  ): Promise<OnboardingDetail> {
    return this.onboardingsService.completeOnboarding(id, toAuditActor(session));
  }

  @Post(':id/cancel')
  @RequirePermission('leases:manage')
  async cancelOnboarding(
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
  ): Promise<OnboardingDetail> {
    return this.onboardingsService.cancelOnboarding(id, toAuditActor(session));
  }
}
