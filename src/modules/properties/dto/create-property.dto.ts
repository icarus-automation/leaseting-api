import { PropertyMode } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsEnum, IsNumber, IsOptional, IsString, IsUUID, MaxLength, Min, MinLength } from 'class-validator';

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
  defaultRatePerSqm?: number;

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
