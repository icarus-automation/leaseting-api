import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';

export class ActivePassesQueryDTO {
  @IsOptional()
  @IsUUID()
  propertyId?: string;

  /** A pass whose cover ends within this many days counts as expiring. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(90)
  withinDays?: number;
}

export class UnpaidPassBillsQueryDTO {
  @IsOptional()
  @IsUUID()
  propertyId?: string;
}
