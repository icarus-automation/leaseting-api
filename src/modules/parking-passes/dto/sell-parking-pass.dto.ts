import { IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

import { PassPaymentFieldsDTO } from './pass-payment-fields.dto';

export class SellParkingPassDTO extends PassPaymentFieldsDTO {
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
}
