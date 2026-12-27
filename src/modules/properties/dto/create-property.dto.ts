import { PricingBasis, PropertyMode } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

import { MAX_PESO_AMOUNT, MAX_PESO_MESSAGE } from '../../../common/constants/peso.const';
import {
  blankEmailToNull,
  blankToNull,
  CONTACT_NAME_MAX,
  CONTACT_PHONE_MAX,
  CONTACT_PHONE_MESSAGE,
  CONTACT_PHONE_PATTERN,
  OFFICE_HOURS_MAX,
} from '../../../common/dto/contact-fields';
import { toBoolean } from '../../../common/dto/query-transforms';

export const LATE_FEE_KINDS = ['FIXED', 'PERCENT'] as const;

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

  /**
   * A late-fee policy for this property's leases instead of Settings › Late fees. True sets
   * it from the lateFee* fields, false removes it, left out keeps it. Leases lock a copy
   * when late fees are turned on, so a change here never alters an existing lease.
   */
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  lateFeeOverride?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(60)
  lateFeeGraceDays?: number;

  @IsOptional()
  @IsIn(LATE_FEE_KINDS, { message: 'lateFeeKind must be FIXED or PERCENT' })
  lateFeeKind?: (typeof LATE_FEE_KINDS)[number];

  /** FIXED: pesos per late bill. */
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(999_999.99)
  lateFeeAmount?: number;

  /** PERCENT: of the unpaid rent, 5 for 5%. */
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100)
  lateFeePercent?: number;

  /** Who this property's tenants contact, shown in Residence Care. A blank value clears the field. */
  @IsOptional()
  @Transform(blankToNull)
  @IsString()
  @MaxLength(CONTACT_NAME_MAX)
  contactName?: string | null;

  @IsOptional()
  @Transform(blankToNull)
  @MaxLength(CONTACT_PHONE_MAX)
  @Matches(CONTACT_PHONE_PATTERN, { message: CONTACT_PHONE_MESSAGE })
  contactPhone?: string | null;

  @IsOptional()
  @Transform(blankEmailToNull)
  @IsEmail()
  @MaxLength(254)
  contactEmail?: string | null;

  @IsOptional()
  @Transform(blankToNull)
  @IsString()
  @MaxLength(OFFICE_HOURS_MAX)
  officeHours?: string | null;
}
