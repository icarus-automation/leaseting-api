import { IsOptional, IsUUID } from 'class-validator';

/**
 * Both ids are optional entry-point prefills: "Onboard tenant" from a tenant
 * row passes tenantId (completes step 1 immediately); "Onboard" from a vacant
 * unit passes unitId (preselects the unit in the lease-terms step).
 */
export class CreateOnboardingDTO {
  @IsOptional()
  @IsUUID()
  tenantId?: string;

  @IsOptional()
  @IsUUID()
  unitId?: string;
}
