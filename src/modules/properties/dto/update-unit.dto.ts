import { OmitType, PartialType } from '@nestjs/mapped-types';
import { Type } from 'class-transformer';
import { IsOptional, ValidateIf, ValidateNested } from 'class-validator';

import { CreateUnitDTO } from './create-unit.dto';
import { MapCoordinatesDTO } from './map-coordinates.dto';

export class UpdateUnitDTO extends PartialType(OmitType(CreateUnitDTO, ['mapCoordinates'] as const)) {
  // Explicit null clears the mapping (unit disappears from the floor plan);
  // omitting the field leaves the stored shape untouched.
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @ValidateNested()
  @Type(() => MapCoordinatesDTO)
  mapCoordinates?: MapCoordinatesDTO | null;
}
