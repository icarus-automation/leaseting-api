import { Allow, Equals, IsInt, IsNumber, IsUUID, Max, Min } from 'class-validator';
import { Type } from 'class-transformer';

export class FixedLateFeeDTO {
  @Equals('FIXED')
  kind!: 'FIXED';

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(999_999.99)
  amount!: number;
}

export class PercentLateFeeDTO {
  @Equals('PERCENT')
  kind!: 'PERCENT';

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100)
  percent!: number;
}

export class DisableLateFeesDTO {
  @Equals('OFF')
  mode!: 'OFF';
}

export class EnableLateFeesDTO {
  @Equals('ON')
  mode!: 'ON';

  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(60)
  graceDays!: number;

  @IsUUID()
  chargeItemId!: string;

  @Allow()
  fee!: FixedLateFeeDTO | PercentLateFeeDTO;
}

export type UpdateLateFeeRuleDTO = DisableLateFeesDTO | EnableLateFeesDTO;
