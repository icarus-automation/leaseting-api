import { Controller, Get, Query } from '@nestjs/common';

import { PaginatedResponse } from '../../common/responses/paginated-api.response';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { AuditEventResponse, AuditEventsService } from './audit-events.service';
import { FilterAuditEventsDTO } from './dto/filter-audit-events.dto';

/**
 * Read-only on purpose: there is no route that edits or deletes an event.
 * Owners and admins hold `audit_log:view`; a custom role may grant it.
 */
@Controller('audit-events')
export class AuditEventsController {
  constructor(
    private readonly auditEventsService: AuditEventsService,
    private readonly propertyScope: PropertyScopeService,
  ) {}

  @Get()
  @RequirePermission('audit_log:view')
  async getAuditEvents(@Query() query: FilterAuditEventsDTO): Promise<PaginatedResponse<AuditEventResponse>> {
    return this.auditEventsService.getAuditEvents(query, await this.propertyScope.resolve());
  }
}
