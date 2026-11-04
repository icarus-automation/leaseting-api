import { IsOptional, IsUUID } from 'class-validator';

export class RenewParkingPassDTO {
  @IsOptional()
  @IsUUID()
  destinationId?: string;

  @IsOptional()
  @IsUUID()
  shiftId?: string;
}
