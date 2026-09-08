import { IsString, MaxLength, MinLength } from 'class-validator';

/**
 * Why the stay is being struck off the floor.
 *
 * Mandatory, and long enough to be a sentence: a void is the only correction an
 * admin can make to a guard's entry, and "wrong plate, corrected at gate 2"
 * is the difference between an audit trail and a hole in one.
 */
export class VoidParkingSessionDTO {
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;
}
