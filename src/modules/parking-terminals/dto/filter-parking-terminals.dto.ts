import { IsOptional, IsUUID } from 'class-validator';

export class FilterParkingTerminalsDTO {
  @IsOptional()
  @IsUUID()
  propertyId?: string;
}
