import { PartialType } from '@nestjs/mapped-types';
import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional } from 'class-validator';

import { CreateFloorDTO } from './create-floor.dto';

export class UpdateFloorDTO extends PartialType(CreateFloorDTO) {
  // Multipart sends booleans as strings; ignored when a new planImage file is uploaded.
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  removePlanImage?: boolean;
}
