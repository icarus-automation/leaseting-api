import { ArrayMaxSize, ArrayUnique, IsArray, IsEmail, IsOptional, IsUUID, MaxLength } from 'class-validator';

import { IsAssignableRoleId } from '../../roles/role-id';
import { MAX_PROPERTY_LIMITS } from '../property-access';

export class CreateInvitationDTO {
  @IsEmail()
  @MaxLength(254)
  email!: string;

  /** `admin`, `member`, or the id of an active custom role. */
  @IsAssignableRoleId()
  role!: string;

  /** The properties the new member is limited to. Leave out, or send `[]`, for every property. */
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(MAX_PROPERTY_LIMITS)
  @IsUUID('all', { each: true })
  propertyIds?: string[];
}
