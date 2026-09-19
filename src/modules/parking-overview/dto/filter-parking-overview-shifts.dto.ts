import { ParkingShiftStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, Max, Min } from 'class-validator';

import { PARKING_OVERVIEW_MAX_LIMIT } from './filter-parking-overview-sessions.dto';
import { ParkingOverviewScopeDTO } from './parking-overview-scope.dto';

export class FilterParkingOverviewShiftsDTO extends ParkingOverviewScopeDTO {
  @IsOptional()
  @IsEnum(ParkingShiftStatus)
  status?: ParkingShiftStatus;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(PARKING_OVERVIEW_MAX_LIMIT)
  limit?: number;
}
