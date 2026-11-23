import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional } from 'class-validator';

import { toBoolean } from '../../../common/dto/query-transforms';

export class OpenResidentDocumentQueryDTO {
  /** `true` downloads the file. Absent or false opens it inline. */
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  download?: boolean;
}
