import { Controller, Get, Param, ParseUUIDPipe, Patch } from '@nestjs/common';
import { OrgRoles, Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import { KitEventResponse, KitService } from './kit-events.service';

@Controller()
@OrgRoles(['owner', 'admin', 'member'])
export class KitEventsController {
  constructor(private readonly kitService: KitService) {}

  @Get('kit/events')
  async getActiveEvents(): Promise<KitEventResponse[]> {
    return this.kitService.getActiveEvents();
  }

  @Get('kit/events/set-aside')
  async getSetAsideEvents(): Promise<KitEventResponse[]> {
    return this.kitService.getSetAsideEvents();
  }

  @Patch('kit/events/:id/dismiss')
  async dismissEvent(
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
  ): Promise<KitEventResponse> {
    return this.kitService.dismissEvent(id, session.user.id);
  }

  @Patch('kit/events/:id/restore')
  async restoreEvent(@Param('id', ParseUUIDPipe) id: string): Promise<KitEventResponse> {
    return this.kitService.restoreEvent(id);
  }
}
