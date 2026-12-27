import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional, IsUUID } from 'class-validator';

import { toBoolean } from '../../../common/dto/query-transforms';

/**
 * How much of a tenant report to send. A year of rows for every tenant is megabytes, so a page
 * asks for the summary first, then for one tenant when it is opened. Left out, both mean
 * the whole report.
 */
export class TenantDetailQueryDTO {
  /** Leaves out the rows under each tenant. Every total and count stays. */
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  summary?: boolean;

  /** Reports on this tenant alone, totals included. */
  @IsOptional()
  @IsUUID()
  residentId?: string;
}
