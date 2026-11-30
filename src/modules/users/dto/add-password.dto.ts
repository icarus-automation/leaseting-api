import { IsString, MaxLength, MinLength } from 'class-validator';

export class AddPasswordDTO {
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  newPassword!: string;
}
