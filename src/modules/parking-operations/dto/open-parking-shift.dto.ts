import { IsUUID } from 'class-validator';

/**
 * Which handheld the guard is standing at. The attendant comes from the
 * session, never from the body: a terminal cannot open a shift for someone
 * else.
 */
export class OpenParkingShiftDTO {
  @IsUUID()
  terminalId!: string;
}
