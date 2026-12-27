import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';

import { PaginationQueryDTO } from '../../../common/dto/pagination-query.dto';
import { PaginatedResponse } from '../../../common/responses/paginated-api.response';
import { AllowAudience } from '../../../core/auth/allow-audience.decorator';
import { PortalSessionService } from '../portal-session.service';
import { PortalAnnouncementResponse, PortalAnnouncementsService } from './portal-announcements.service';

/** Building notices, for the resident signed in. */
@Controller('portal/announcements')
@AllowAudience('resident')
export class PortalAnnouncementsController {
  constructor(
    private readonly announcements: PortalAnnouncementsService,
    private readonly portalSession: PortalSessionService,
  ) {}

  @Get()
  async getAnnouncements(@Query() query: PaginationQueryDTO): Promise<PaginatedResponse<PortalAnnouncementResponse>> {
    const ctx = await this.portalSession.requireAccount();
    return this.announcements.getAnnouncements(ctx, query);
  }

  @Get(':id')
  async getAnnouncement(@Param('id', ParseUUIDPipe) id: string): Promise<PortalAnnouncementResponse> {
    const ctx = await this.portalSession.requireAccount();
    return this.announcements.getAnnouncement(ctx, id);
  }
}
