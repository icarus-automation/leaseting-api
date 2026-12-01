import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

import { toTrimmed } from '../../../common/dto/query-transforms';
import { MAX_CANCEL_REASON_LENGTH } from '../maintenance-request.constants';

const REASON_REQUIRED = 'Give a reason for cancelling this request.';

export class CancelMaintenanceRequestDTO {
  /** The tenant reads this in Residence Care. */
  @Transform(toTrimmed)
  @MaxLength(MAX_CANCEL_REASON_LENGTH)
  @IsNotEmpty({ message: REASON_REQUIRED })
  @IsString({ message: REASON_REQUIRED })
  cancelReason!: string;
}
