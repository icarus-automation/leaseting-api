import { ParkingSessionStatus } from '@prisma/client';
import { IsEnum, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

export class FilterParkingSessionsDTO {
  @IsOptional()
  @IsUUID()
  terminalId?: string;

  @IsOptional()
  @IsEnum(ParkingSessionStatus)
  status?: ParkingSessionStatus;

  @IsOptional()
  @IsString()
  @MaxLength(16)
  plate?: string;
}
