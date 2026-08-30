import { IsString, MaxLength, MinLength } from 'class-validator';

export class ChangePortalPasswordDTO {
  @IsString()
  @MinLength(1)
  currentPassword!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(128)
  newPassword!: string;
}
