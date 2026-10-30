import { IsString, MaxLength, MinLength } from 'class-validator';

export class InvitationTokenDTO {
  /** The `token` query parameter of the emailed accept link. */
  @IsString()
  @MinLength(1)
  @MaxLength(256)
  token!: string;
}
