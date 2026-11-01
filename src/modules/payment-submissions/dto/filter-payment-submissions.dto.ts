import { PaymentSubmissionStatus } from '@prisma/client';
import { IsEnum, IsOptional, IsUUID } from 'class-validator';

import { PaginationQueryDTO } from '../../../common/dto/pagination-query.dto';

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
}
