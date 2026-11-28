import { PricingBasis, PropertyMode } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

import { MAX_PESO_AMOUNT, MAX_PESO_MESSAGE } from '../../../common/constants/peso.const';
import { toBoolean } from '../../../common/dto/query-transforms';

export class CreatePropertyDTO {
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @IsUUID()
  propertyTypeId!: string;

  @IsEnum(PropertyMode)
  mode!: PropertyMode;

  @IsString()
  @MinLength(2)
  @MaxLength(200)
  addressLine!: string;

  @IsString()
  @MinLength(2)
  @MaxLength(100)
  city!: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_PESO_AMOUNT, { message: MAX_PESO_MESSAGE })
  defaultRatePerSqm?: number;

  @IsOptional()
  @IsEnum(PricingBasis)
  duesPricingBasis?: PricingBasis;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_PESO_AMOUNT, { message: MAX_PESO_MESSAGE })
  duesAmount?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_PESO_AMOUNT, { message: MAX_PESO_MESSAGE })
  duesRatePerSqm?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(31)
  duesDueDay?: number;

  /** Whether Leaseting bills electricity on this property's new leases. Left out: yes. Sent as multipart text. */
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  billsElectricityByDefault?: boolean;

  /** Whether Leaseting bills water on this property's new leases. Left out: yes. Sent as multipart text. */
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  billsWaterByDefault?: boolean;
}
