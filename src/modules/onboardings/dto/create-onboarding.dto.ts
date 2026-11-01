import { IsOptional, IsUUID } from 'class-validator';

export class CreateOnboardingDTO {
  @IsOptional()
  @IsUUID()
  residentId?: string;

  @IsOptional()
  @IsUUID()
  unitId?: string;
}
