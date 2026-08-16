import { IsIn, IsOptional } from 'class-validator';

import type { UnitOccupancyStatus } from '../unit-status.util';

export class FilterUnitsDTO {
  @IsOptional()
  @IsIn(['OCCUPIED', 'VACANT'])
  occupancy?: UnitOccupancyStatus;
}
