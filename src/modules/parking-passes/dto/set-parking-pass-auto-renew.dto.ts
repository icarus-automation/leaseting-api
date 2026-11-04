import { IsBoolean } from 'class-validator';

export class SetParkingPassAutoRenewDTO {
  @IsBoolean()
  autoRenew!: boolean;
}
