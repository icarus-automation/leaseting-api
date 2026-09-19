import { Type } from 'class-transformer';
import { IsNumber, IsOptional, IsUUID, Min } from 'class-validator';

export class ExitParkingSessionDTO {
  @IsUUID()
  shiftId!: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  amountTendered!: number;

  @IsOptional()
  @IsUUID()
  ratePlanId?: string;
}
