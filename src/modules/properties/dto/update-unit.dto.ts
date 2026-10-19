import { OmitType, PartialType } from '@nestjs/mapped-types';
import { Type } from 'class-transformer';
import { IsNumber, IsOptional, Min, ValidateIf, ValidateNested } from 'class-validator';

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
  ratePerSqmOverride?: number | null;
}
