import { IsDateString, IsEnum, IsOptional, IsUUID } from 'class-validator';

/**
 * Which side of the ledger a row represents.
 *
 * BILLED   — rows are bills, dated by due date. "What did we charge them?"
 * COLLECTED — rows are payments, dated by paid-on date. "What cash came in?"
 *
 * The two rarely agree in the same window (a November bill paid in December
 * lands in a different month on each basis), which is exactly why the report
 * carries the switch instead of picking one.
 */
export enum RevenueBasis {
  BILLED = 'BILLED',
  COLLECTED = 'COLLECTED',
}

export class RevenueByTenantQueryDTO {
  /** Inclusive start, yyyy-MM-dd. Defaults to the first of the current month. */
  @IsOptional()
  @IsDateString()
  from?: string;

  /** Inclusive end, yyyy-MM-dd. Defaults to today. */
  @IsOptional()
  @IsDateString()
  to?: string;

  @IsOptional()
  @IsEnum(RevenueBasis)
  basis: RevenueBasis = RevenueBasis.BILLED;

  /** Narrows to leases on units in one property. */
  @IsOptional()
  @IsUUID()
  propertyId?: string;
}
