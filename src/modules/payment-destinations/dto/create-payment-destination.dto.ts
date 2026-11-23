import { PaymentDestinationType } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, IsString, IsUUID, MaxLength, Min, MinLength } from 'class-validator';

/**
 * Sent as multipart with the QR image. Which account fields are required depends on
 * `type` (see destinationFieldsFor): bank and e-wallet take accountName and
 * accountNumber, crypto takes network and walletAddress.
 */
export class CreatePaymentDestinationDTO {
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  displayName!: string;

  @IsEnum(PaymentDestinationType)
  type!: PaymentDestinationType;

  @IsString()
  @MinLength(1)
  @MaxLength(60)
  providerName!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  accountName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  accountNumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  network?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  walletAddress?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  instructions?: string;

  /** The property this destination is for. Empty (multipart has no null) means the organization fallback. */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (value === '' ? null : value))
  @IsUUID()
  propertyId?: string | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  displayOrder?: number;
}
