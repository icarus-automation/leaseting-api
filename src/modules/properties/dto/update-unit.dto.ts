import { OmitType, PartialType } from '@nestjs/mapped-types';
import { Type } from 'class-transformer';
import { IsNumber, IsOptional, Max, Min, ValidateIf, ValidateNested } from 'class-validator';

import { MAX_PESO_AMOUNT, MAX_PESO_MESSAGE } from '../../../common/constants/peso.const';
import { CreateUnitDTO } from './create-unit.dto';
import { MapCoordinatesDTO } from './map-coordinates.dto';

export class UpdateUnitDTO extends PartialType(
  OmitType(CreateUnitDTO, ['mapCoordinates', 'floorAreaSqm', 'ratePerSqmOverride'] as const),
) {
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @ValidateNested()
  @Type(() => MapCoordinatesDTO)
  mapCoordinates?: MapCoordinatesDTO | null;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  floorAreaSqm?: number | null;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_PESO_AMOUNT, { message: MAX_PESO_MESSAGE })
  ratePerSqmOverride?: number | null;
}
