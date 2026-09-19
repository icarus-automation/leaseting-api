import { Type } from 'class-transformer';
import { IsOptional, IsString, Matches, MaxLength, MinLength, ValidateNested } from 'class-validator';

import { CreateOrganizationAdminDTO } from './create-organization-admin.dto';

export class CreateOrganizationDTO {
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @IsOptional()
  @IsString()
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
    message: 'slug must be lowercase alphanumeric words separated by single hyphens',
  })
  slug?: string;

  @ValidateNested()
  @Type(() => CreateOrganizationAdminDTO)
  admin!: CreateOrganizationAdminDTO;
}
