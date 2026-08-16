import { OmitType, PartialType } from '@nestjs/mapped-types';
import { Type } from 'class-transformer';
import { IsOptional, ValidateIf, ValidateNested } from 'class-validator';

import { CreateBillDTO } from './create-bill.dto';
import { UtilityDetailDTO } from './utility-detail.dto';

export class UpdateBillDTO extends PartialType(OmitType(CreateBillDTO, ['utilityDetail'] as const)) {
  // Explicit null clears the meter-reading breakdown (amount then comes from
  // the body); omitting the field leaves the stored breakdown untouched.
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @ValidateNested()
  @Type(() => UtilityDetailDTO)
  utilityDetail?: UtilityDetailDTO | null;
}
