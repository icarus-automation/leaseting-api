import { IsDateString, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

import { IsDateOnly } from '../../../common/dto/date-only.decorator';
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

  /** The Manila day the pass was bought, which starts its first month. Left out, today. */
  @IsOptional()
  @IsDateOnly()
  @IsDateString({ strict: true })
  startDate?: string;
}
