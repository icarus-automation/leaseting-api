import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

import { toTrimmed } from '../../../common/dto/query-transforms';
import { MAX_REOPEN_NOTE_LENGTH } from '../maintenance-request.constants';

const NOTE_REQUIRED = 'Say what still needs fixing.';

export class ReopenMaintenanceRequestDTO {
  @Transform(toTrimmed)
  @MaxLength(MAX_REOPEN_NOTE_LENGTH)
  @IsNotEmpty({ message: NOTE_REQUIRED })
  @IsString({ message: NOTE_REQUIRED })
  reopenNote!: string;
}
