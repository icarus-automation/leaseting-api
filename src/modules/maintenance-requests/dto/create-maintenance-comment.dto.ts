import { Transform } from 'class-transformer';
import { IsBoolean, IsNotEmpty, IsString, MaxLength } from 'class-validator';

import { toTrimmed } from '../../../common/dto/query-transforms';
import { MAX_COMMENT_LENGTH } from '../maintenance-request.constants';

const BODY_REQUIRED = 'Write a message first.';

/** A resident's reply. It has no way to say internal: the portal refuses unknown fields. */
export class CreateMaintenanceCommentDTO {
  @Transform(toTrimmed)
  @MaxLength(MAX_COMMENT_LENGTH)
  @IsNotEmpty({ message: BODY_REQUIRED })
  @IsString({ message: BODY_REQUIRED })
  body!: string;
}

export class CreateStaffMaintenanceCommentDTO extends CreateMaintenanceCommentDTO {
  /** Required, so a caller that forgets it gets a 400 instead of showing the tenant a staff note. */
  @IsBoolean({ message: 'Say whether this is an internal note or a reply to the tenant.' })
  isInternal!: boolean;
}
