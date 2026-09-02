import { IsEmail, IsString, MaxLength, MinLength } from 'class-validator';

export class CreateParkingAttendantDTO {
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  name!: string;

  @IsEmail()
  email!: string;

  // Always chosen by the admin, never generated: the terminal has no
  // change-password screen, and a guard types this on a handheld keypad.
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password!: string;
}
