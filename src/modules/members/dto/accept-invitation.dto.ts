import { Transform } from 'class-transformer';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

import { toPersonName } from '../../../common/dto/query-transforms';
import { InvitationTokenDTO } from './invitation-token.dto';

export class AcceptInvitationDTO extends InvitationTokenDTO {
  /** Required when the email has no Leaseting account yet; ignored otherwise. */
  @IsOptional()
  @Transform(toPersonName)
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  name?: string;

  /**
   * A new account's password, or the existing account's current one. Not
   * needed when the caller is already signed in as the invited email.
   */
  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password?: string;
}
