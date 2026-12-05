import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { toAuditActor } from '../members/member-records';
import { MorningBriefQueryDTO } from './dto/morning-brief-query.dto';
import { RefreshMorningBriefDTO } from './dto/refresh-morning-brief.dto';
import { UpdateMorningBriefSettingsDTO } from './dto/update-morning-brief-settings.dto';
import { MorningBriefResponse, MorningBriefsResponse } from './morning-brief.response';
import { MorningBriefSettingsService } from './morning-brief-settings.service';
import { MorningBriefsService } from './morning-briefs.service';
import type { BriefSettings } from './schedule/brief-schedule';

@Controller('morning-briefs')
export class MorningBriefsController {
  constructor(
    private readonly briefs: MorningBriefsService,
    private readonly settings: MorningBriefSettingsService,
  ) {}

  @Get()
  @RequirePermission('morning_brief:view')
  list(@Query() query: MorningBriefQueryDTO, @Session() session: UserSession): Promise<MorningBriefsResponse> {
    return this.briefs.list(session.user.id, query.propertyId);
  }

  @Post('refresh')
  @RequirePermission('morning_brief:view')
  refresh(@Body() body: RefreshMorningBriefDTO, @Session() session: UserSession): Promise<MorningBriefResponse> {
    return this.briefs.refresh(session.user.id, body.propertyId);
  }

  @Post(':id/read')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('morning_brief:view')
  markRead(@Param('id', ParseUUIDPipe) id: string, @Session() session: UserSession): Promise<void> {
    return this.briefs.markRead(session.user.id, id);
  }

  @Get('settings')
  @RequirePermission('organization:view')
  getSettings(): Promise<BriefSettings> {
    return this.settings.get();
  }

  @Patch('settings')
  @RequirePermission('organization:update')
  updateSettings(@Body() body: UpdateMorningBriefSettingsDTO, @Session() session: UserSession): Promise<BriefSettings> {
    return this.settings.update(body, toAuditActor(session));
  }
}
