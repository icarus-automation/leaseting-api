import { AnnouncementAudience } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';

import { IsDateOnly } from '../../../common/dto/date-only.decorator';
import { toTrimmed } from '../../../common/dto/query-transforms';
import {
  MAX_ANNOUNCEMENT_BODY_LENGTH,
  MAX_ANNOUNCEMENT_TITLE_LENGTH,
  MAX_ANNOUNCEMENT_UNITS,
} from '../announcement.constants';

const TITLE_REQUIRED = 'Give the notice a title.';
const BODY_REQUIRED = 'Write the message.';

/** Everything staff write on a notice. An edit sends all of it, so an audience never changes by half. */
export class AnnouncementContentDTO {
  @Transform(toTrimmed)
  @MaxLength(MAX_ANNOUNCEMENT_TITLE_LENGTH)
  @IsNotEmpty({ message: TITLE_REQUIRED })
  @IsString({ message: TITLE_REQUIRED })
  title!: string;

  @Transform(toTrimmed)
  @MaxLength(MAX_ANNOUNCEMENT_BODY_LENGTH)
  @IsNotEmpty({ message: BODY_REQUIRED })
  @IsString({ message: BODY_REQUIRED })
  body!: string;

  @IsEnum(AnnouncementAudience, { message: 'Choose who this notice is for.' })
  audience!: AnnouncementAudience;

  /** For PROPERTY, the property. For UNITS, the one the units are in. */
  @IsOptional()
  @IsUUID()
  propertyId?: string | null;

  /** For UNITS only. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_ANNOUNCEMENT_UNITS, {
    message: `Choose at most ${MAX_ANNOUNCEMENT_UNITS} units, or send the notice to the whole property.`,
  })
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  unitIds?: string[];

  /** The last day residents see it. Leave it out, or send null, to keep it up until it is removed. */
  @IsOptional()
  @IsDateOnly()
  expiresOn?: string | null;
}
