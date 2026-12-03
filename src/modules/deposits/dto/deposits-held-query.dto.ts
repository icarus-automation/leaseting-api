import { IsDateString, IsOptional, IsUUID } from 'class-validator';

export class DepositsHeldQueryDTO {
  /** Balances as of the end of this day. Left out: today. */
  @IsOptional()
  @IsDateString()
  asOf?: string;

  @IsOptional()
  @IsUUID()
  propertyId?: string;
}
