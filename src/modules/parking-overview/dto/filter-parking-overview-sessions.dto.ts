import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

import { ParkingOverviewScopeDTO } from './parking-overview-scope.dto';

/**
 * Which half of the floor the admin is looking at.
 *
 * The two views are not one query with a different status filter: in-park is
 * read oldest-first (the vehicle that has been in longest is the one being
 * asked about), while the activity log is read newest-first. Naming the view
 * keeps that ordering explicit rather than inferred from whichever statuses
 * happen to be selected.
 */
export enum ParkingOverviewView {
  /** Stays still on the floor. */
  IN_PARK = 'IN_PARK',
  /** Stays that have ended: collected exits and admin voids. Read-only. */
  ACTIVITY = 'ACTIVITY',
}

export const PARKING_OVERVIEW_DEFAULT_LIMIT = 100;
export const PARKING_OVERVIEW_MAX_LIMIT = 200;

export class FilterParkingOverviewSessionsDTO extends ParkingOverviewScopeDTO {
  @IsOptional()
  @IsEnum(ParkingOverviewView)
  view?: ParkingOverviewView;

  /** Partial plate, case-insensitive. */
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
