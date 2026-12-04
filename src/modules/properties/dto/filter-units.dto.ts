import { IsIn, IsOptional, IsUUID } from 'class-validator';

import type { UnitOccupancyStatus } from '../unit-status.util';

/** Current units, or the archived ones a manager can restore. */
export type UnitListScope = 'active' | 'archived';

export class FilterUnitsDTO {
  @IsOptional()
  @IsIn(['OCCUPIED', 'VACANT'])
  occupancy?: UnitOccupancyStatus;

  @IsOptional()
  @IsIn(['active', 'archived'])
  scope?: UnitListScope;

  @IsOptional()
  @IsUUID()
  propertyId?: string;
}
