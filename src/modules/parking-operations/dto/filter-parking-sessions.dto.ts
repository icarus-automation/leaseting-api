import { ParkingSessionStatus } from '@prisma/client';
import { IsEnum, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

/**
 * The in-park list, and the plate search a guard falls back to when the stub is
 * gone. Defaults to open stays at every terminal in the organization — a
 * vehicle can enter at one gate and leave by another.
 */
export class FilterParkingSessionsDTO {
  @IsOptional()
  @IsUUID()
  terminalId?: string;

  @IsOptional()
  @IsEnum(ParkingSessionStatus)
  status?: ParkingSessionStatus;

  /** Partial plate, case-insensitive. Short enough that a typo is cheap. */
  @IsOptional()
  @IsString()
  @MaxLength(16)
  plate?: string;
}
