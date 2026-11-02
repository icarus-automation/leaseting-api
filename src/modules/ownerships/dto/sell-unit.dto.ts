import { Type } from 'class-transformer';
import { IsBoolean, IsDateString, IsNumber, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';

export class SellUnitDTO {
  @IsUUID()
  residentId!: string;

  @IsDateString()
  startDate!: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  price?: number;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;

  @IsOptional()
  @IsBoolean()
  billsElectricity?: boolean;

  @IsOptional()
  @IsBoolean()
  billsWater?: boolean;
}
