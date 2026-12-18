import { BillStatus, BillType } from '@prisma/client';
import { IsEnum, IsIn, IsOptional } from 'class-validator';

import { PaginationQueryDTO } from '../../../common/dto/pagination-query.dto';

/** Residents see unpaid and paid bills only. A cancelled bill is never returned to them. */
const PORTAL_BILL_STATUSES = [BillStatus.UNPAID, BillStatus.PAID] as const;

export class FilterPortalBillsDTO extends PaginationQueryDTO {
  @IsOptional()
  @IsIn(PORTAL_BILL_STATUSES)
  status?: (typeof PORTAL_BILL_STATUSES)[number];

  @IsOptional()
  @IsEnum(BillType)
  type?: BillType;
}
