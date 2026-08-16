import { PartialType } from '@nestjs/mapped-types';
import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional } from 'class-validator';

import { CreatePropertyDTO } from './create-property.dto';

export class UpdatePropertyDTO extends PartialType(CreatePropertyDTO) {
  // Multipart sends booleans as strings; ignored when a new image file is uploaded.
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  removeImage?: boolean;
}
