import { Type } from 'class-transformer';
import { IsNumber, IsOptional, IsString, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';

import { MapCoordinatesDTO } from './map-coordinates.dto';

export class CreateUnitDTO {
  @IsString()
  @MinLength(1)
  @MaxLength(20)
  unitNo!: string;

  // Asking rent shown for vacant units ("Potential Rent" in the mockup);
  // the contracted rent is snapshotted onto the lease at signing.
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
