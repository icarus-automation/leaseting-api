import { BillType, PaymentSubmissionStatus } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsEnum, IsNumber, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';

import { IsDateOnly } from '../../../common/dto/date-only.decorator';
import { PaginationQueryDTO } from '../../../common/dto/pagination-query.dto';
import { toNumber } from '../../../common/dto/query-transforms';

export class FilterPaymentSubmissionsDTO extends PaginationQueryDTO {
  @IsOptional()
  @IsEnum(PaymentSubmissionStatus)
  status?: PaymentSubmissionStatus;

  @IsOptional()
  @IsUUID()
  residentId?: string;

  @IsOptional()
  @IsUUID()
  billId?: string;

  @IsOptional()
  @IsUUID()
  propertyId?: string;

  /** The type of the bill the submission pays. */
  @IsOptional()
  @IsEnum(BillType)
  billType?: BillType;

  /**
   * Words in the tenant's name, the reference number, or the destination or
   * account name. Every word must match.
   */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;

  /** First day the tenant says they paid. */
  @IsOptional()
  @IsDateOnly()
  paidFrom?: string;

  /** Last day the tenant says they paid. */
  @IsOptional()
  @IsDateOnly()
  paidTo?: string;

  @IsOptional()
  @Transform(toNumber)
  @IsNumber()
  @Min(0)
  amountMin?: number;

  @IsOptional()
  @Transform(toNumber)
  @IsNumber()
  @Min(0)
  amountMax?: number;
}
