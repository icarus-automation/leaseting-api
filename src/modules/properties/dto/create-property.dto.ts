import { IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

// Sent as multipart/form-data (optional `image` file field rides alongside).
export class CreatePropertyDTO {
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @IsUUID()
  propertyTypeId!: string;

  @IsString()
  @MinLength(2)
  @MaxLength(200)
  addressLine!: string;

  @IsString()
  @MinLength(2)
  @MaxLength(100)
  city!: string;
}
