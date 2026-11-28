import { BillType } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  Equals,
  IsArray,
  IsBoolean,
  IsDateString,
  IsDefined,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

import { MAX_PESO_AMOUNT, MAX_PESO_MESSAGE } from '../../../common/constants/peso.const';
import { MANUAL_BILL_TYPES, manualBillTypeMessage } from '../../bills/bill-type-labels.const';
import { PaymentMethodFieldsDTO } from '../../payment-destinations/dto/payment-method-fields.dto';

export const ONBOARDING_STEP_KEYS = [
  'overview',
  'resident',
  'consent',
  'requirements',
  'lease-terms',
  'deposit',
  'contract',
  'move-in-payment',
  'turnover',
] as const;

export type OnboardingStepKey = (typeof ONBOARDING_STEP_KEYS)[number];

const MAX_CHARGE_LINES = 20;
const MAX_ONE_TIME_CHARGES = 20;

export class UpdateOnboardingStepDTO {
  @IsDefined()
  @IsObject()
  data!: Record<string, unknown>;
}

export class ChargeLineDTO {
  @IsOptional()
  @IsUUID()
  chargeItemId?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(60)
  name!: string;

  @IsIn(MANUAL_BILL_TYPES, { message: manualBillTypeMessage })
  billType!: BillType;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  description?: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_PESO_AMOUNT, { message: MAX_PESO_MESSAGE })
  amount!: number;
}

/** A one-time charge billed at move-in. The item's name and bill type are copied on save. */
export class OneTimeChargeDTO {
  @IsUUID()
  chargeItemId!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(60)
  name!: string;

  @IsIn(MANUAL_BILL_TYPES, { message: manualBillTypeMessage })
  billType!: BillType;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  description?: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(MAX_PESO_AMOUNT, { message: MAX_PESO_MESSAGE })
  amount!: number;
}

export class OverviewStepDTO {
  @IsUUID()
  unitId!: string;

  @IsDateString()
  startDate!: string;

  @IsDateString()
  endDate!: string;
}

export class ResidentStepDTO {
  @IsUUID()
  residentId!: string;
}

/**
 * The staff member confirms the tenant read the privacy notice and signed the
 * printed consent form. Saving records a STAFF_ATTESTED consent to
 * `noticeVersionId`, which must be the current version.
 */
export class ConsentStepDTO {
  @IsBoolean()
  @Equals(true, { message: 'Confirm that the tenant read the privacy notice and signed the printed consent form' })
  attested!: boolean;

  @IsUUID()
  noticeVersionId!: string;
}

/** Label the staff client writes on `POST /residents/:residentId/documents` for the required ID. */
export const ONBOARDING_GOVERNMENT_ID_DOCUMENT_LABEL = 'Onboarding · Valid ID';

export class RequirementsStepDTO {
  @IsBoolean()
  @Equals(true, { message: 'A valid government ID is required to proceed' })
  validId!: boolean;

  @IsOptional()
  @IsBoolean()
  proofOfIncome?: boolean;

  @IsOptional()
  @IsBoolean()
  priorAddress?: boolean;
}

export class LeaseTermsStepDTO {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(31)
  dueDay!: number;

  @IsArray()
  @ArrayMinSize(1, { message: 'Add at least one rent charge' })
  @ArrayMaxSize(MAX_CHARGE_LINES)
  @ValidateNested({ each: true })
  @Type(() => ChargeLineDTO)
  charges!: ChargeLineDTO[];

  /** Whether Leaseting bills the new lease's electricity. Left out: the property's default. */
  @IsOptional()
  @IsBoolean()
  billsElectricity?: boolean;

  /** Whether Leaseting bills the new lease's water. Left out: the property's default. */
  @IsOptional()
  @IsBoolean()
  billsWater?: boolean;
}

export class DepositStepDTO {
  @IsBoolean()
  collectsAdvance!: boolean;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(12)
  advanceMonths!: number;

  @IsBoolean()
  holdsDeposit!: boolean;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(12)
  depositMonths!: number;

  /** Billed once at move-in, each as its own bill, such as a key deposit. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_ONE_TIME_CHARGES)
  @ValidateNested({ each: true })
  @Type(() => OneTimeChargeDTO)
  oneTimeCharges?: OneTimeChargeDTO[];
}

export class ContractStepDTO {
  @IsOptional()
  @IsUUID()
  documentId?: string;

  @IsOptional()
  @IsBoolean()
  deferred?: boolean;
}

export class MoveInPaymentStepDTO extends PaymentMethodFieldsDTO {
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_PESO_AMOUNT, { message: MAX_PESO_MESSAGE })
  advanceAmount!: number;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_PESO_AMOUNT, { message: MAX_PESO_MESSAGE })
  depositAmount!: number;

  /** Received for each one-time charge, in the deposit step's order. Left out means none. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_ONE_TIME_CHARGES)
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 }, { each: true })
  @Min(0, { each: true })
  @Max(MAX_PESO_AMOUNT, { each: true, message: MAX_PESO_MESSAGE })
  oneTimeAmounts?: number[];

  @IsDateString()
  paidOn!: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  referenceNo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;
}

export class TurnoverStepDTO {
  @IsBoolean()
  @Equals(true, { message: 'Keys must be handed over before completing' })
  keysHanded!: boolean;

  @IsBoolean()
  @Equals(true, { message: 'The unit must be inspected before completing' })
  unitInspected!: boolean;

  @IsBoolean()
  @Equals(true, { message: 'Utility meters must be read before completing' })
  utilitiesRead!: boolean;
}

export const ONBOARDING_STEP_DTOS: Record<OnboardingStepKey, new () => object> = {
  overview: OverviewStepDTO,
  resident: ResidentStepDTO,
  consent: ConsentStepDTO,
  requirements: RequirementsStepDTO,
  'lease-terms': LeaseTermsStepDTO,
  deposit: DepositStepDTO,
  contract: ContractStepDTO,
  'move-in-payment': MoveInPaymentStepDTO,
  turnover: TurnoverStepDTO,
};
