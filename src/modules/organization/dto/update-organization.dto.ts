import { Transform } from 'class-transformer';
import { IsEmail, IsOptional, IsString, MaxLength, MinLength, ValidateIf } from 'class-validator';

import type { OrganizationPatch } from '../organization-patch';

function blankToNull({ value }: { value: unknown }): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

export class UpdateOrganizationDTO {
  @ValidateIf((o: UpdateOrganizationDTO) => o.name !== undefined)
  @Transform(({ value }): unknown => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @Transform(blankToNull)
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MinLength(2)
  @MaxLength(200)
  addressLine?: string | null;

  @IsOptional()
  @Transform(blankToNull)
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  city?: string | null;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    const blanked = blankToNull({ value });
    return typeof blanked === 'string' ? blanked.toLowerCase() : blanked;
  })
  @ValidateIf((_, value) => value !== null)
  @IsEmail()
  @MaxLength(254)
  contactEmail?: string | null;

  @IsOptional()
  @Transform(blankToNull)
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(2048)
  logo?: string | null;
}

export function toOrganizationPatch(body: UpdateOrganizationDTO): OrganizationPatch {
  const patch: OrganizationPatch = {};
  if (body.name !== undefined) patch.name = body.name;
  if (body.addressLine !== undefined) patch.addressLine = body.addressLine;
  if (body.city !== undefined) patch.city = body.city;
  if (body.contactEmail !== undefined) patch.contactEmail = body.contactEmail;
  if (body.logo !== undefined) patch.logo = body.logo;
  return patch;
}
