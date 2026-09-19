import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

import { toTrimmed } from '../../../common/dto/query-transforms';
import {
  MAX_MAINTENANCE_REQUEST_NOTES_LENGTH,
  MAX_MAINTENANCE_REQUEST_TITLE_LENGTH,
} from '../maintenance-request.constants';

export class CreateMaintenanceRequestDTO {
  @Transform(toTrimmed)
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_MAINTENANCE_REQUEST_TITLE_LENGTH)
  title!: string;

  @Transform(toTrimmed)
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_MAINTENANCE_REQUEST_NOTES_LENGTH)
  notes!: string;
}
