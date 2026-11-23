import { OmitType, PartialType } from '@nestjs/mapped-types';
import { BillType } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsEnum, IsOptional, ValidateIf, ValidateNested } from 'class-validator';

import { CreateBillDTO } from './create-bill.dto';
import { UtilityDetailDTO } from './utility-detail.dto';

export class UpdateBillDTO extends PartialType(OmitType(CreateBillDTO, ['utilityDetail', 'type', 'chargeItemId'] as const)) {
  /** Any type, so an edit can resend a parking pass bill's own type. The service refuses a change to or from it. */
  @IsOptional()
  @IsEnum(BillType)
  type?: BillType;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @ValidateNested()
  @Type(() => UtilityDetailDTO)
  utilityDetail?: UtilityDetailDTO | null;
}
