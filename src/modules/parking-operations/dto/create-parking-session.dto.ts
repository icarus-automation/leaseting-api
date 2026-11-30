import { IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

export class CreateParkingSessionDTO {
  @IsUUID()
  shiftId!: string;

  @IsUUID()
  vehicleTypeId!: string;

  @IsString()
  @MinLength(2)
  @MaxLength(16)
  plateNumber!: string;

  /** The pass a plate or card check called valid. It is checked again on entry. */
  @IsOptional()
  @IsUUID()
  passId?: string;
}
