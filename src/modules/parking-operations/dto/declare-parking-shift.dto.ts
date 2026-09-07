import { Type } from 'class-transformer';
import { IsNumber, IsOptional, IsString, MaxLength, Min } from 'class-validator';

/**
 * The cash the guard counted at the end of the shift. What the API expected is
 * never sent by the handheld — it is computed and snapshotted server-side, so a
 * declaration cannot be made to agree with the till by editing the request.
 */
export class DeclareParkingShiftDTO {
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  declaredCash!: number;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;
}
