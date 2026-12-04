import { IsDateString, IsEnum, IsOptional, Matches } from 'class-validator';

import { ParkingOverviewScopeDTO } from './parking-overview-scope.dto';

/** How the revenue chart groups money. Values are the query-string spellings. */
export enum ParkingRevenueGranularity {
  DAILY = 'daily',
  WEEKLY = 'weekly',
  MONTHLY = 'monthly',
}

export class FilterParkingRevenueTrendsDTO extends ParkingOverviewScopeDTO {
  @IsOptional()
  @IsEnum(ParkingRevenueGranularity)
  granularity?: ParkingRevenueGranularity;

  /** First Manila calendar day, inclusive. Omitted: the chart's usual lookback ending on `to`. */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  from?: string;

  /** Last Manila calendar day, inclusive. Omitted: today in Manila. */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  to?: string;
}
