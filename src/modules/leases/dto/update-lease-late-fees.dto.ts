import { Type } from 'class-transformer';
import { Allow, IsBoolean, IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';

export const LEASE_LATE_FEE_POLICY_CHOICES = ['DEFAULT', 'CUSTOM'] as const;

/**
 * Automatic late fees for one lease. Turning them on locks a copy of the chosen policy on
 * the lease: its current default (the property's override, else Settings › Late fees) or
 * a custom one. Turning them off keeps the locked policy for reference.
 */
export class UpdateLeaseLateFeesDTO {
  @IsBoolean()
  enabled!: boolean;

  /** Required to turn late fees on. Left out when turning them off: the locked policy stays. */
  @IsOptional()
  @IsIn(LEASE_LATE_FEE_POLICY_CHOICES, { message: 'policy must be DEFAULT or CUSTOM' })
  policy?: (typeof LEASE_LATE_FEE_POLICY_CHOICES)[number];

  /** CUSTOM only: days after the due date before the fee posts. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(60)
  graceDays?: number;

  /** CUSTOM only: { kind: 'FIXED', amount } or { kind: 'PERCENT', percent }, as in Settings › Late fees. */
  @IsOptional()
  @Allow()
  fee?: unknown;

  /** Required true to turn late fees on: the policy matches the signed lease and Philippine law. */
  @IsOptional()
  @IsBoolean()
  confirmLegal?: boolean;
}
