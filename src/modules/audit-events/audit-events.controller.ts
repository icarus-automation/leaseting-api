import { Controller, Get, Query } from '@nestjs/common';

import { PaginatedResponse } from '../../common/responses/paginated-api.response';
import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { AuditEventResponse, AuditEventsService } from './audit-events.service';
import { FilterAuditEventsDTO } from './dto/filter-audit-events.dto';

/**
 * Read-only on purpose: there is no route that edits or deletes an event.
 * The catalog has no audit code yet, so the log is gated on `members:update`,
 * which only owners and admins hold.
 */
@Controller('audit-events')
export class AuditEventsController {
  constructor(private readonly auditEventsService: AuditEventsService) {}

  @Get()
  @RequirePermission('members:update')
  async getAuditEvents(@Query() query: FilterAuditEventsDTO): Promise<PaginatedResponse<AuditEventResponse>> {
    return this.auditEventsService.getAuditEvents(query);
  }
}
