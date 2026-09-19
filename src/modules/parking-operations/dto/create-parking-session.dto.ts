import { IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

export class CreateParkingSessionDTO {
  @IsUUID()
  shiftId!: string;

  @IsUUID()
  vehicleTypeId!: string;

  @IsString()
  @MinLength(2)
  @MaxLength(16)
  plateNumber!: string;
}
