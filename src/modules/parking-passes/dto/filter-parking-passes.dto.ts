import { IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

export class FilterParkingPassesDTO {
  @IsOptional()
  @IsUUID()
  propertyId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  plate?: string;
}

export class CheckParkingPassDTO {
  @IsUUID()
  propertyId!: string;

  @IsString()
  @MaxLength(20)
  plate!: string;
}
