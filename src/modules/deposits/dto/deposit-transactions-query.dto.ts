import { IsDateString, IsOptional, IsUUID } from 'class-validator';

export class DepositTransactionsQueryDTO {
  /** First day of the range. Left out: the first of this month. */
  @IsOptional()
  @IsDateString()
  from?: string;

  /** Last day of the range, included. Left out: today. */
  @IsOptional()
  @IsDateString()
  to?: string;

  @IsOptional()
  @IsUUID()
  propertyId?: string;
}
