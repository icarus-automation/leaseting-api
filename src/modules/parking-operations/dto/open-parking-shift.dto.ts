import { IsUUID } from 'class-validator';

export class OpenParkingShiftDTO {
  @IsUUID()
  terminalId!: string;
}
