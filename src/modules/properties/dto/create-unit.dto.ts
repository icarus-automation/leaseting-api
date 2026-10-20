import { PricingBasis } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsEnum, IsNumber, IsOptional, IsString, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';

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
