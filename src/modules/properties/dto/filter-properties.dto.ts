import { IsIn, IsOptional } from 'class-validator';

import { PaginationQueryDTO } from '../../../common/dto/pagination-query.dto';

/** Current properties, or the archived ones a manager can restore. */
export type PropertyListScope = 'active' | 'archived';

export class FilterPropertiesDTO extends PaginationQueryDTO {
  @IsOptional()
  @IsIn(['active', 'archived'])
  scope?: PropertyListScope;
}
