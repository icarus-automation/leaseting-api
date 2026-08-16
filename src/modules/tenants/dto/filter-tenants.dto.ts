import { IsOptional, IsString, MaxLength } from 'class-validator';

import { PaginationQueryDTO } from '../../../common/dto/pagination-query.dto';

export class FilterTenantsDTO extends PaginationQueryDTO {
  // Case-insensitive match against first or last name.
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;
}
