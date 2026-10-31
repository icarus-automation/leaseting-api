import { Transform } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

import { ALL_PERMISSIONS } from '../../../core/auth/permissions';
import {
  ROLE_DESCRIPTION_MAX_LENGTH,
  ROLE_NAME_MAX_LENGTH,
  ROLE_NAME_MIN_LENGTH,
  normalizeRoleText,
} from '../role-policy';

const toRoleText = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? normalizeRoleText(value) : value;

// Whitespace is already single spaces by now; anything else invisible is refused.
const NO_CONTROL_CHARACTERS = /^\P{Cc}*$/u;
const NO_CONTROL_CHARACTERS_MESSAGE = '$property cannot contain control characters';

const PERMISSION_CODE_MAX_LENGTH = 64;

export class CreateRoleDTO {
  /** Unique in the organization, whatever the case. */
  @Transform(toRoleText)
  @IsString()
  @MinLength(ROLE_NAME_MIN_LENGTH)
  @MaxLength(ROLE_NAME_MAX_LENGTH)
  @Matches(NO_CONTROL_CHARACTERS, { message: NO_CONTROL_CHARACTERS_MESSAGE })
  name!: string;

  /** Empty or null for none. */
  @IsOptional()
  @Transform(toRoleText)
  @IsString()
  @MaxLength(ROLE_DESCRIPTION_MAX_LENGTH)
  @Matches(NO_CONTROL_CHARACTERS, { message: NO_CONTROL_CHARACTERS_MESSAGE })
  description?: string | null;

  /**
   * Catalog codes. The service names any unknown or non-grantable code in
   * its refusal, so the codes are only shape-checked here.
   */
  @IsArray()
  @ArrayMaxSize(ALL_PERMISSIONS.length)
  @IsString({ each: true })
  @MaxLength(PERMISSION_CODE_MAX_LENGTH, { each: true })
  permissions!: string[];
}
