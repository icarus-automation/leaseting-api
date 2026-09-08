import { ParkingShiftStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, Max, Min } from 'class-validator';

import { PARKING_OVERVIEW_MAX_LIMIT } from './filter-parking-overview-sessions.dto';
import { ParkingOverviewScopeDTO } from './parking-overview-scope.dto';

/**
 * Defaults to DECLARED, the queue an admin actually works: cash counted by
 * the guard and waiting on a confirm. OPEN and CONFIRMED are reachable for
 * looking back at a gate that is still trading or a till already signed off.
 */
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
