import { ArrayMaxSize, ArrayUnique, IsArray, IsEmail, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

import { MAX_PROPERTY_LIMITS } from '../../members/property-access';

export class CreateParkingAttendantDTO {
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  name!: string;

  @IsEmail()
  email!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password!: string;

  /** The properties whose terminals they work. Leave out, or send `[]`, for every property. */
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(MAX_PROPERTY_LIMITS)
  @IsUUID('all', { each: true })
  propertyIds?: string[];
}
