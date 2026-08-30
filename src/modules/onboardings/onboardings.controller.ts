import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';

import { OrgRoles } from '@thallesp/nestjs-better-auth';

import { CreateOnboardingDTO } from './dto/create-onboarding.dto';
import { FilterOnboardingsDTO } from './dto/filter-onboardings.dto';
import { UpdateOnboardingStepDTO } from './dto/onboarding-step.dto';
import { OnboardingDetail, OnboardingListItem, OnboardingsService } from './onboardings.service';

@Controller('onboardings')
@OrgRoles(['owner', 'admin', 'member'])
export class OnboardingsController {
  constructor(private readonly onboardingsService: OnboardingsService) {}

  @Post()
  async createOnboarding(@Body() body: CreateOnboardingDTO): Promise<OnboardingDetail> {
    return this.onboardingsService.createOnboarding(body);
  }

  @Get()
  async getAllOnboardings(@Query() query: FilterOnboardingsDTO): Promise<OnboardingListItem[]> {
    return this.onboardingsService.getAllOnboardings(query);
  }

  @Get(':id')
  async getOnboarding(@Param('id', ParseUUIDPipe) id: string): Promise<OnboardingDetail> {
    return this.onboardingsService.getOnboarding(id);
  }

  // Step payloads are validated per-step inside the service — the endpoint is
  // shared across all six steps, so the global pipe only sees { data }.
  @Patch(':id/steps/:stepKey')
  async updateOnboardingStep(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('stepKey') stepKey: string,
    @Body() body: UpdateOnboardingStepDTO,
  ): Promise<OnboardingDetail> {
    return this.onboardingsService.updateOnboardingStep(id, stepKey, body.data);
  }

  @Post(':id/complete')
  async completeOnboarding(@Param('id', ParseUUIDPipe) id: string): Promise<OnboardingDetail> {
    return this.onboardingsService.completeOnboarding(id);
  }

  @Post(':id/cancel')
  async cancelOnboarding(@Param('id', ParseUUIDPipe) id: string): Promise<OnboardingDetail> {
    return this.onboardingsService.cancelOnboarding(id);
  }
}
