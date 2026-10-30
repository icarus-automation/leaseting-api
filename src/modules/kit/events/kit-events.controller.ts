import { Controller, Get, Param, ParseUUIDPipe, Patch } from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import { RequirePermission } from '../../../core/auth/require-permission.decorator';
import { KitEventResponse, KitService } from './kit-events.service';

@Controller()
export class KitEventsController {
  constructor(private readonly kitService: KitService) {}

  @Get('kit/events')
  @RequirePermission('kit:use')
  async getActiveEvents(): Promise<KitEventResponse[]> {
    return this.kitService.getActiveEvents();
  }

  @Get('kit/events/set-aside')
  @RequirePermission('kit:use')
  async getSetAsideEvents(): Promise<KitEventResponse[]> {
    return this.kitService.getSetAsideEvents();
  }

  @Patch('kit/events/:id/dismiss')
  @RequirePermission('kit:use')
  async dismissEvent(
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
  ): Promise<KitEventResponse> {
    return this.kitService.dismissEvent(id, session.user.id);
  }

  @Patch('kit/events/:id/restore')
  @RequirePermission('kit:use')
  async restoreEvent(@Param('id', ParseUUIDPipe) id: string): Promise<KitEventResponse> {
    return this.kitService.restoreEvent(id);
  }
}
