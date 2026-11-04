import { IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

export class SellParkingPassDTO {
  @IsUUID()
  propertyId!: string;

  @IsUUID()
  vehicleTypeId!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(20)
  plate!: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  holderName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  holderContact?: string;

  @IsOptional()
  @IsUUID()
  leaseId?: string;

  @IsOptional()
  @IsUUID()
  ownershipId?: string;

  @IsOptional()
  @IsUUID()
  destinationId?: string;

  @IsOptional()
  @IsUUID()
  shiftId?: string;
}
