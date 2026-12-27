import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import { PaginatedResponse } from '../../common/responses/paginated-api.response';
import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { toAuditActor } from '../members/member-records';
import type { AnnouncementResponse } from './announcement.response';
import { AnnouncementsService } from './announcements.service';
import { AnnouncementContentDTO } from './dto/announcement-content.dto';
import { CreateAnnouncementDTO } from './dto/create-announcement.dto';
import { FilterAnnouncementsDTO } from './dto/filter-announcements.dto';

/** Building notices, for staff. */
@Controller('announcements')
export class AnnouncementsController {
  constructor(private readonly announcementsService: AnnouncementsService) {}

  @Get()
  @RequirePermission('announcements:view')
  async getAnnouncements(@Query() query: FilterAnnouncementsDTO): Promise<PaginatedResponse<AnnouncementResponse>> {
    return this.announcementsService.getAnnouncements(query);
  }

  /** Saves a draft, or publishes right away with `publish: true`. */
  @Post()
  @RequirePermission('announcements:manage')
  async createAnnouncement(
    @Body() body: CreateAnnouncementDTO,
    @Session() session: UserSession,
  ): Promise<AnnouncementResponse> {
    return this.announcementsService.createAnnouncement(body, toAuditActor(session));
  }

  @Put(':id')
  @RequirePermission('announcements:manage')
  async updateAnnouncement(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: AnnouncementContentDTO,
    @Session() session: UserSession,
  ): Promise<AnnouncementResponse> {
    return this.announcementsService.updateAnnouncement(id, body, toAuditActor(session));
  }

  @Post(':id/publish')
  @RequirePermission('announcements:manage')
  @HttpCode(200)
  async publishAnnouncement(
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
  ): Promise<AnnouncementResponse> {
    return this.announcementsService.publishAnnouncement(id, toAuditActor(session));
  }

  @Post(':id/remove')
  @RequirePermission('announcements:manage')
  @HttpCode(200)
  async removeAnnouncement(
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
  ): Promise<AnnouncementResponse> {
    return this.announcementsService.removeAnnouncement(id, toAuditActor(session));
  }
}
