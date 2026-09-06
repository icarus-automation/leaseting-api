import { IsBoolean, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

export class CreateParkingTerminalDTO {
  @IsString()
  @MinLength(2)
  @MaxLength(60)
  name!: string;

  @IsUUID()
  propertyId!: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
