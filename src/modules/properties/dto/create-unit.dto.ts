import { PricingBasis } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsEnum, IsNumber, IsOptional, IsString, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';

import { MAX_PESO_AMOUNT, MAX_PESO_MESSAGE } from '../../../common/constants/peso.const';
import { MapCoordinatesDTO } from './map-coordinates.dto';

export class CreateUnitDTO {
  @IsString()
  @MinLength(1)
  @MaxLength(20)
  unitNo!: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_PESO_AMOUNT, { message: MAX_PESO_MESSAGE })
  monthlyRent?: number;

  @IsOptional()
  @IsEnum(PricingBasis)
  pricingBasis?: PricingBasis;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  floorAreaSqm?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_PESO_AMOUNT, { message: MAX_PESO_MESSAGE })
  ratePerSqmOverride?: number;

  @IsOptional()
  @ValidateNested()
  @Type(() => MapCoordinatesDTO)
  mapCoordinates?: MapCoordinatesDTO;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;
}
