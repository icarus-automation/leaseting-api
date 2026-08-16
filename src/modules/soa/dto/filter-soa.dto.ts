import { IsOptional, IsUUID } from 'class-validator';

import { PaginationQueryDTO } from '../../../common/dto/pagination-query.dto';

export class FilterSoaDTO extends PaginationQueryDTO {
  @IsOptional()
  @IsUUID()
  leaseId?: string;

  /** All statements across the tenant's leases (tenant-profile deep link). */
  @IsOptional()
  @IsUUID()
  tenantId?: string;
}
