import { OmitType, PartialType } from '@nestjs/mapped-types';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsNumber, IsOptional, Min, ValidateIf } from 'class-validator';

import { CreatePropertyDTO } from './create-property.dto';

export class UpdatePropertyDTO extends PartialType(
  OmitType(CreatePropertyDTO, ['defaultRatePerSqm', 'mode'] as const),
) {
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  defaultRatePerSqm?: number | null;

  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  removeImage?: boolean;
}
