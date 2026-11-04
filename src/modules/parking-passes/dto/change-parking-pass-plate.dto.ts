import { IsString, MaxLength, MinLength } from 'class-validator';

export class ChangeParkingPassPlateDTO {
  @IsString()
  @MinLength(1)
  @MaxLength(20)
  plate!: string;
}
