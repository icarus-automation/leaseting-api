import { OmitType, PartialType } from '@nestjs/mapped-types';
import { Type } from 'class-transformer';
import { IsOptional, ValidateIf, ValidateNested } from 'class-validator';

import { CreateBillDTO } from './create-bill.dto';
import { UtilityDetailDTO } from './utility-detail.dto';

export class UpdateBillDTO extends PartialType(OmitType(CreateBillDTO, ['utilityDetail'] as const)) {
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @ValidateNested()
  @Type(() => UtilityDetailDTO)
  utilityDetail?: UtilityDetailDTO | null;
}
