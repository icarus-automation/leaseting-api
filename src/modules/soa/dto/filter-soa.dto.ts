import { IsOptional, IsUUID } from 'class-validator';

import { PaginationQueryDTO } from '../../../common/dto/pagination-query.dto';

export class FilterSoaDTO extends PaginationQueryDTO {
  @IsOptional()
  @IsUUID()
  leaseId?: string;

  @IsOptional()
  @IsUUID()
  ownershipId?: string;

  @IsOptional()
  @IsUUID()
  residentId?: string;
}
