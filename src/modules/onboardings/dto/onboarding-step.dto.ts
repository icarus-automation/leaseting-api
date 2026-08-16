import { PaymentMethod } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  Equals,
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
} from 'class-validator';

/**
 * Wizard steps in walk order. `stepsState` on TenantOnboarding maps each key
 * to `{ completedAt, data }`, where `data` is validated by the matching DTO
 * below at PATCH time (the endpoint is shared across steps, so validation
 * happens in the service instead of the global pipe).
 */
export const ONBOARDING_STEP_KEYS = [
  'tenant',
  'requirements',
  'lease-terms',
  'contract',
  'move-in-payment',
  'turnover',
] as const;

export type OnboardingStepKey = (typeof ONBOARDING_STEP_KEYS)[number];

export class UpdateOnboardingStepDTO {
  @IsDefined()
  @IsObject()
  data!: Record<string, unknown>;
}

/** Step 1 — pick or create the tenant (creation reuses POST /tenants). */
export class TenantStepDTO {
  @IsUUID()
  tenantId!: string;
}

/** Step 2 — requirements checklist; a valid government ID is non-negotiable. */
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

/** Step 3 — the lease terms; the lease itself is only created at completion. */
export class LeaseTermsStepDTO {
  @IsUUID()
  unitId!: string;

  @IsDateString()
  startDate!: string;

  @IsDateString()
  endDate!: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  monthlyRent!: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(31)
  dueDay!: number;

  /** Months of rent collected up front (PH practice: 1). */
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(12)
  advanceMonths!: number;

  /** Months of security deposit (PH practice: 2). */
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(12)
  depositMonths!: number;
}

/** Step 4 — signed contract scan, or explicitly deferred to after move-in. */
export class ContractStepDTO {
  @IsOptional()
  @IsUUID()
  documentId?: string;

  @IsOptional()
  @IsBoolean()
  deferred?: boolean;
}

/** Step 5 — money received at move-in; bills + payments post at completion. */
export class MoveInPaymentStepDTO {
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  advanceAmount!: number;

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

/** Step 6 — physical turnover checklist; every box must be ticked. */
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
  tenant: TenantStepDTO,
  requirements: RequirementsStepDTO,
  'lease-terms': LeaseTermsStepDTO,
  contract: ContractStepDTO,
  'move-in-payment': MoveInPaymentStepDTO,
  turnover: TurnoverStepDTO,
};
