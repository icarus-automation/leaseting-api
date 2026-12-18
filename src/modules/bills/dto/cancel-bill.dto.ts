import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

import { toTrimmed } from '../../../common/dto/query-transforms';

const REASON_REQUIRED = 'Give a reason for cancelling this bill.';

/** A cancellation always says why. Surrounding spaces are dropped, so a blank reason is refused. */
export class CancelBillDTO {
  @Transform(toTrimmed)
  @MaxLength(500)
  @IsNotEmpty({ message: REASON_REQUIRED })
  @IsString({ message: REASON_REQUIRED })
  reason!: string;
}
