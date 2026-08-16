import { IsEmail, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

export class CreateTenantDTO {
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  firstName!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(80)
  lastName!: string;

  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  email?: string;

  // Local or international formats, digits with optional +, spaces, or dashes.
  @IsString()
  @Matches(/^\+?[0-9][0-9 -]{6,19}$/, {
    message: 'contactNo must be a valid phone number (digits, optional +, spaces or dashes)',
  })
  contactNo!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;
}
