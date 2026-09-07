import { Type } from 'class-transformer';
import { IsNumber, IsOptional, IsUUID, Min } from 'class-validator';

/**
 * Collecting for a stay. Cash only in v1, so there is no method field, and no
 * waive or override: a fee the guard disagrees with is an admin void in the web
 * client (Phase 2B), never a figure typed at the gate.
 *
 * The fee itself is never sent — the API prices the stay at the moment of exit
 * and rejects a tender that does not cover it.
 */
export class ExitParkingSessionDTO {
  @IsUUID()
  shiftId!: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  amountTendered!: number;

  /**
   * Overrides the organization's default transient plan for this one stay —
   * the monthly-style board an attendant is told to use for a particular
   * vehicle. Omitted at every ordinary gate.
   */
  @IsOptional()
  @IsUUID()
  ratePlanId?: string;
}
