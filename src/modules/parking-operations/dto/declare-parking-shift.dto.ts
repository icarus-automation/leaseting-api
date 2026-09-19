import { Type } from 'class-transformer';
import { IsNumber, IsOptional, IsString, MaxLength, Min } from 'class-validator';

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
