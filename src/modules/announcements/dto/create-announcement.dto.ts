import { IsBoolean, IsOptional } from 'class-validator';

import { AnnouncementContentDTO } from './announcement-content.dto';

export class CreateAnnouncementDTO extends AnnouncementContentDTO {
  /** Publishes it right away. Left out, it is saved as a draft no resident sees. */
  @IsOptional()
  @IsBoolean()
  publish?: boolean;
}
