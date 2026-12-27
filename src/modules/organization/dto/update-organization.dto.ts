import { Transform } from 'class-transformer';
import { IsEmail, IsOptional, IsString, Matches, MaxLength, MinLength, ValidateIf } from 'class-validator';

import {
  blankEmailToNull,
  blankToNull,
  CONTACT_PHONE_MAX,
  CONTACT_PHONE_MESSAGE,
  CONTACT_PHONE_PATTERN,
  OFFICE_HOURS_MAX,
} from '../../../common/dto/contact-fields';
import type { OrganizationPatch } from '../organization-patch';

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
  @Transform(blankEmailToNull)
  @ValidateIf((_, value) => value !== null)
  @IsEmail()
  @MaxLength(254)
  contactEmail?: string | null;

  @IsOptional()
  @Transform(blankToNull)
  @ValidateIf((_, value) => value !== null)
  @MaxLength(CONTACT_PHONE_MAX)
  @Matches(CONTACT_PHONE_PATTERN, { message: CONTACT_PHONE_MESSAGE })
  contactPhone?: string | null;

  /** When the office is open, as tenants read it: "Mon to Sat, 9 AM to 6 PM". */
  @IsOptional()
  @Transform(blankToNull)
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(OFFICE_HOURS_MAX)
  officeHours?: string | null;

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
  if (body.contactPhone !== undefined) patch.contactPhone = body.contactPhone;
  if (body.officeHours !== undefined) patch.officeHours = body.officeHours;
  if (body.logo !== undefined) patch.logo = body.logo;
  return patch;
}
