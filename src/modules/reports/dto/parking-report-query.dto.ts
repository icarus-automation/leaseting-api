import { IsDateString, IsOptional, IsUUID } from 'class-validator';

export class ParkingReportQueryDTO {
  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;

  @IsOptional()
  @IsUUID()
  propertyId?: string;

  @IsOptional()
  @IsUUID()
  terminalId?: string;
}
