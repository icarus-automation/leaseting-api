import { Type } from 'class-transformer';
import { IsDateString, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';

export class DelinquencyQueryDTO {
  /** The date behaviour is assessed as of, yyyy-MM-dd. Defaults to today. */
  @IsOptional()
  @IsDateString()
  asOf?: string;

  /**
   * How far back to look for a pattern. Twelve months is a full lease cycle —
   * short enough that a tenant who has since reformed drops off the list, long
   * enough that one bad month does not make someone "chronic".
   */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(36)
  months: number = 12;

  /** Narrows to leases on units in one property. */
  @IsOptional()
  @IsUUID()
  propertyId?: string;
}
