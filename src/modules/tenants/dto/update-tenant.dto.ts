import { PartialType } from '@nestjs/mapped-types';
import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional } from 'class-validator';

import { CreateTenantDTO } from './create-tenant.dto';

export class UpdateTenantDTO extends PartialType(CreateTenantDTO) {
  // Multipart sends booleans as strings; ignored when a new photo file is uploaded.
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  removePhoto?: boolean;
}
