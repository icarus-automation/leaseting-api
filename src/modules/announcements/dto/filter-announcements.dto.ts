import { IsIn, IsOptional, IsUUID } from 'class-validator';

import { PaginationQueryDTO } from '../../../common/dto/pagination-query.dto';
import { ANNOUNCEMENT_STATUSES, type AnnouncementStatus } from '../announcement-status';

export class FilterAnnouncementsDTO extends PaginationQueryDTO {
  @IsOptional()
  @IsIn(ANNOUNCEMENT_STATUSES)
  status?: AnnouncementStatus;

  /** Every notice someone at this property gets: its own, its units', and the organization-wide ones. */
  @IsOptional()
  @IsUUID()
  propertyId?: string;
}
