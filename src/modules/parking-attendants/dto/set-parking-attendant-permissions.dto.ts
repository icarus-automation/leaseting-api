import { ArrayUnique, IsArray, IsIn } from 'class-validator';

import { PARKING_ATTENDANT_PERMISSIONS } from '../../../core/auth/permissions';

export class SetParkingAttendantPermissionsDTO {
  /** Every code this login holds from now on. `[]` takes them back. */
  @IsArray()
  @ArrayUnique()
  @IsIn(PARKING_ATTENDANT_PERMISSIONS, { each: true })
  permissions!: string[];
}
