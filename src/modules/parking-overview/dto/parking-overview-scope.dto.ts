import { IsOptional, IsUUID } from 'class-validator';

export class ParkingOverviewScopeDTO {
  @IsOptional()
  @IsUUID()
  propertyId?: string;

  @IsOptional()
  @IsUUID()
  terminalId?: string;
}
