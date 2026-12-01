import { MaintenanceRequestStatus } from '@prisma/client';
import { IsEnum, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

import { IsDateOnly } from '../../../common/dto/date-only.decorator';
import { PaginationQueryDTO } from '../../../common/dto/pagination-query.dto';

export class FilterMaintenanceRequestsDTO extends PaginationQueryDTO {
  @IsOptional()
  @IsEnum(MaintenanceRequestStatus)
  status?: MaintenanceRequestStatus;

  @IsOptional()
  @IsUUID()
  propertyId?: string;

  @IsOptional()
  @IsUUID()
  unitId?: string;

  @IsOptional()
  @IsUUID()
  residentId?: string;

  /** Words in the title, the notes, the tenant's name or the unit number. Every word must match. */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;

  /** First Manila day the request was filed. */
  @IsOptional()
  @IsDateOnly()
  createdFrom?: string;

  /** Last Manila day the request was filed. */
  @IsOptional()
  @IsDateOnly()
  createdTo?: string;
}
