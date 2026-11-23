import { Body, Controller, Get, Param, ParseIntPipe, Post } from '@nestjs/common';
import { AllowAnonymous, Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { toAuditActor } from '../members/member-records';
import { PublishPrivacyNoticeDTO } from './dto/publish-privacy-notice.dto';
import type { PrivacyNoticeVersionDetail } from './privacy-notice.records';
import { PrivacyNoticeResponse, PrivacyNoticesService, PublicPrivacyNoticeResponse } from './privacy-notices.service';

@Controller('privacy-notice')
export class PrivacyNoticesController {
  constructor(private readonly notices: PrivacyNoticesService) {}

  @Get()
  @RequirePermission('organization:view')
  async getNotice(): Promise<PrivacyNoticeResponse> {
    return this.notices.getNotice();
  }

  @Get('versions/:version')
  @RequirePermission('organization:view')
  async getVersion(@Param('version', ParseIntPipe) version: number): Promise<PrivacyNoticeVersionDetail> {
    return this.notices.getVersion(version);
  }

  @Post('versions')
  @RequirePermission('organization:update')
  async publish(@Body() body: PublishPrivacyNoticeDTO, @Session() session: UserSession): Promise<PrivacyNoticeResponse> {
    return this.notices.publish(body.body, toAuditActor(session));
  }
}

/**
 * The notice anyone can read, at the stable link the staff app serves as
 * /privacy/:slug. It always answers with the current version.
 */
@Controller('public/privacy-notices')
export class PublicPrivacyNoticesController {
  constructor(private readonly notices: PrivacyNoticesService) {}

  @Get(':slug')
  @AllowAnonymous()
  async getPublicNotice(@Param('slug') slug: string): Promise<PublicPrivacyNoticeResponse> {
    return this.notices.getPublicNotice(slug);
  }
}
