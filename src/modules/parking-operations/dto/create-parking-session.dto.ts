import { IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

/**
 * A vehicle arriving at the gate. Plate and vehicle type are both required:
 * the type is what the rate board prices, and the plate is the only way back to
 * a stay whose stub was lost.
 *
 * The terminal, the attendant and the entry time all come from the shift and
 * the session, so a stub cannot be back-dated or attributed elsewhere.
 */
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
