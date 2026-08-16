import { Type } from 'class-transformer';
import { IsDateString, IsNumber, IsOptional, IsPositive, Max, Min } from 'class-validator';

// Meter-reading breakdown for ELECTRICITY/WATER bills. The server derives the
// bill amount from these figures; the client's amount is ignored when present.
export class UtilityDetailDTO {
  @IsDateString()
  periodFrom!: string;

  @IsDateString()
  periodTo!: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  previousReading!: number;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  presentReading!: number;

  /** Rate per consumed unit (₱/kWh or ₱/cu.m). */
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0.0001)
  multiplier!: number;

  /** Fraction, e.g. 0.03 for a 3% landlord admin fee added on the subtotal. */
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @Max(1)
  adminFeeRate: number = 0;

  /** Fraction, e.g. 0.12 for the 12% VAT added on top of the total. */
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @Max(1)
  vatRate: number = 0;

  /** Fraction, e.g. 0.02 for the 2% withholding tax deducted from the total. */
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @Max(1)
  whtRate: number = 0;

  /**
   * Audit-only: the provider bill total the rate was derived from
   * (Maynilad-style total ÷ consumption). Never used in computation.
   */
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @IsPositive()
  totalBillAmount?: number;

  /** Audit-only: the provider bill's total consumption behind a derived rate. */
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @IsPositive()
  totalConsumption?: number;
}
