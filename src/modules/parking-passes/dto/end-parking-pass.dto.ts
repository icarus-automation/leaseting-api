import { IsString, MaxLength, MinLength } from 'class-validator';

export class EndParkingPassDTO {
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;
}
