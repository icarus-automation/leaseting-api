import { Transform } from 'class-transformer';
import { IsEmail, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

import { toPersonName } from '../../../common/dto/query-transforms';

export class CreateResidentDTO {
  @Transform(toPersonName)
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  firstName!: string;

  @Transform(toPersonName)
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  lastName!: string;

  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  email?: string;

  @IsString()
  @Matches(/^\+?[0-9][0-9 -]{6,19}$/, {
    message: 'Enter a valid phone number. Digits, an optional +, and spaces or dashes are allowed.',
  })
  contactNo!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;
}
