import { Transform } from 'class-transformer';
import { IsOptional, IsString, MaxLength } from 'class-validator';

import { toTrimmed } from '../../../common/dto/query-transforms';
import { MAX_RESOLVE_NOTE_LENGTH } from '../maintenance-request.constants';

export class ResolveMaintenanceRequestDTO {
  @IsOptional()
  @Transform(toTrimmed)
  @IsString()
  @MaxLength(MAX_RESOLVE_NOTE_LENGTH)
  resolveNote?: string;
}
