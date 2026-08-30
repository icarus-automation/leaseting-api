import { Type } from 'class-transformer';
import { IsArray, IsInt, IsUUID, Min, ValidateNested } from 'class-validator';

class ReorderDestinationItemDTO {
  @IsUUID()
  id!: string;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  displayOrder!: number;
}

export class ReorderPaymentDestinationsDTO {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ReorderDestinationItemDTO)
  items!: ReorderDestinationItemDTO[];
}
