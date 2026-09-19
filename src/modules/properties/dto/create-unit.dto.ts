import { Type } from 'class-transformer';
import { IsNumber, IsOptional, IsString, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';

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
  @ValidateNested()
  @Type(() => MapCoordinatesDTO)
  mapCoordinates?: MapCoordinatesDTO;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;
}
