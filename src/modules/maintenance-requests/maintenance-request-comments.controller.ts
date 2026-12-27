import { Body, Controller, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { CreateStaffMaintenanceCommentDTO } from './dto/create-maintenance-comment.dto';
import { MaintenanceRequestCommentsService } from './maintenance-request-comments.service';
import type { StaffMaintenanceRequestDetailResponse } from './maintenance-request.response';

/** Apart from MaintenanceRequestsController because no morning brief lists a comment. */
@Controller('maintenance-requests/:id/comments')
export class MaintenanceRequestCommentsController {
  constructor(private readonly comments: MaintenanceRequestCommentsService) {}

  /** `isInternal: true` for a note only staff see, `false` for a reply the resident reads. */
  @Post()
  @RequirePermission('maintenance_requests:manage')
  async addMaintenanceRequestComment(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CreateStaffMaintenanceCommentDTO,
    @Session() session: UserSession,
  ): Promise<StaffMaintenanceRequestDetailResponse> {
    return this.comments.addStaffComment(id, body, session.user.id);
  }
}
