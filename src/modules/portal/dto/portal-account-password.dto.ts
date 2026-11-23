import { IsString, MaxLength, MinLength } from 'class-validator';

/** The resident's current password, re-entered before their app account is deleted. */
export class PortalAccountPasswordDTO {
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  password!: string;
}
