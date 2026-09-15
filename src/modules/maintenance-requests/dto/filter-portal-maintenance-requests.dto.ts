import { MaintenanceRequestStatus } from '@prisma/client';
import { IsEnum, IsOptional } from 'class-validator';

import { PaginationQueryDTO } from '../../../common/dto/pagination-query.dto';

/** Residence Care list. Always the signed-in tenant's own requests, so no tenant or unit filters. */
export class FilterPortalMaintenanceRequestsDTO extends PaginationQueryDTO {
  @IsOptional()
  @IsEnum(MaintenanceRequestStatus)
  status?: MaintenanceRequestStatus;
}
