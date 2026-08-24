import { BillType, PaymentMethod } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  Equals,
  IsArray,
  IsBoolean,
  IsDateString,
  IsDefined,
  IsEnum,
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

/**
 * Wizard steps in walk order. `stepsState` on TenantOnboarding maps each key
 * to `{ completedAt, data }`, where `data` is validated by the matching DTO
 * below at PATCH time (the endpoint is shared across steps, so validation
 * happens in the service instead of the global pipe).
 */
export const ONBOARDING_STEP_KEYS = [
  'overview',
  'tenant',
  'requirements',
  'lease-terms',
  'deposit',
  'contract',
  'move-in-payment',
  'turnover',
] as const;

export type OnboardingStepKey = (typeof ONBOARDING_STEP_KEYS)[number];

/** Guards a runaway charge list without capping any realistic lease. */
const MAX_CHARGE_LINES = 20;

export class UpdateOnboardingStepDTO {
  @IsDefined()
  @IsObject()
  data!: Record<string, unknown>;
}

/**
 * One money line on a lease — rent or deposit. `name` and `billType` are
 * snapshotted from the org's ChargeItem catalogue at the moment of picking, so
 * renaming or archiving the catalogue item later never rewrites this lease's
 * history. `chargeItemId` is kept only to pre-select the picker on resume.
 */
export class ChargeLineDTO {
  @IsOptional()
  @IsUUID()
  chargeItemId?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(60)
  name!: string;

  @IsEnum(BillType)
  billType!: BillType;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  description?: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  amount!: number;
}

/** Step 1 — which unit, and for how long. Property is implied by the unit. */
export class OverviewStepDTO {
  @IsUUID()
  unitId!: string;

  @IsDateString()
  startDate!: string;

  @IsDateString()
  endDate!: string;
}

/** Step 2 — pick or create the tenant (creation reuses POST /tenants). */
export class TenantStepDTO {
  @IsUUID()
  tenantId!: string;
}

/** Step 3 — requirements checklist; a valid government ID is non-negotiable. */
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

/**
 * Step 4 — the recurring rent charges. Their sum becomes the lease's
 * `monthlyRent`, which is what the nightly rent run bills; the lines
 * themselves are snapshotted onto `lease.rentCharges` for the breakdown.
 */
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
}

/**
 * Step 5 — money collected up front. Both are multiples of the full monthly
 * rent from the previous step (PH practice: 1 month advance, 2 months
 * deposit), so neither repeats the charge lines that already add up to it.
 * A "no" answer means zero months, checked in the service.
 */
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
}

/** Step 6 — signed contract scan, or explicitly deferred to after move-in. */
export class ContractStepDTO {
  @IsOptional()
  @IsUUID()
  documentId?: string;

  @IsOptional()
  @IsBoolean()
  deferred?: boolean;
}

/** Step 7 — money received at move-in; bills + payments post at completion. */
export class MoveInPaymentStepDTO {
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  advanceAmount!: number;

  /** Total received against the deposit bills; allocated oldest-line-first. */
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  depositAmount!: number;

  @IsDateString()
  paidOn!: string;

  @IsEnum(PaymentMethod)
  method!: PaymentMethod;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  referenceNo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;
}

/** Step 8 — physical turnover checklist; every box must be ticked. */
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
  tenant: TenantStepDTO,
  requirements: RequirementsStepDTO,
  'lease-terms': LeaseTermsStepDTO,
  deposit: DepositStepDTO,
  contract: ContractStepDTO,
  'move-in-payment': MoveInPaymentStepDTO,
  turnover: TurnoverStepDTO,
};
