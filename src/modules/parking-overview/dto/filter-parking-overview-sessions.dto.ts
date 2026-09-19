import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

import { ParkingOverviewScopeDTO } from './parking-overview-scope.dto';

export enum ParkingOverviewView {
  IN_PARK = 'IN_PARK',
  ACTIVITY = 'ACTIVITY',
}

export const PARKING_OVERVIEW_DEFAULT_LIMIT = 100;
export const PARKING_OVERVIEW_MAX_LIMIT = 200;

export class FilterParkingOverviewSessionsDTO extends ParkingOverviewScopeDTO {
  @IsOptional()
  @IsEnum(ParkingOverviewView)
  view?: ParkingOverviewView;

  @IsOptional()
  @IsString()
  @MaxLength(16)
  plate?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(PARKING_OVERVIEW_MAX_LIMIT)
  limit?: number;
}
