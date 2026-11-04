import { Type } from 'class-transformer';
import {
  ArrayUnique,
  IsArray,
  IsInt,
  IsNumber,
  IsUUID,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

export class ParkingPassPriceDTO {
  @IsUUID()
  vehicleTypeId!: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  amount!: number;
}

export class ReplaceParkingPassPricesDTO {
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(366)
  graceDays!: number;

  @IsArray()
  @ArrayUnique((price: ParkingPassPriceDTO) => price.vehicleTypeId)
  @ValidateNested({ each: true })
  @Type(() => ParkingPassPriceDTO)
  prices!: ParkingPassPriceDTO[];
}
