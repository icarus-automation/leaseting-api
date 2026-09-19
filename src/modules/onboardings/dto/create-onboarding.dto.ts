import { IsOptional, IsUUID } from 'class-validator';

export class CreateOnboardingDTO {
  @IsOptional()
  @IsUUID()
  tenantId?: string;

  @IsOptional()
  @IsUUID()
  unitId?: string;
}
