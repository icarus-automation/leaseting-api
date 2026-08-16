import { OnboardingStatus } from '@prisma/client';
import { IsEnum, IsOptional } from 'class-validator';

export class FilterOnboardingsDTO {
  @IsOptional()
  @IsEnum(OnboardingStatus)
  status?: OnboardingStatus;
}
