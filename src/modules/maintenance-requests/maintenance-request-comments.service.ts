import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { CreateMaintenanceCommentDTO, CreateStaffMaintenanceCommentDTO } from './dto/create-maintenance-comment.dto';
import { isUniqueViolation, toIdempotencyKey } from './idempotency-key.util';
import type {
  MaintenanceRequestDetailResponse,
  StaffMaintenanceRequestDetailResponse,
} from './maintenance-request.response';
import { MaintenanceRequestsService, REQUEST_NOT_FOUND } from './maintenance-requests.service';

type NewComment = Pick<
  Prisma.MaintenanceRequestCommentUncheckedCreateInput,
  'body' | 'isInternal' | 'byResident' | 'authorUserId' | 'idempotencyKey'
>;

/**
 * The thread on a maintenance request: replies the resident and staff both
 * read, and notes only staff read. Any status takes one, and none is ever
 * edited or deleted. The request itself is not touched, so nothing a resident
 * reads, such as `updatedAt`, gives an internal note away.
 */
@Injectable()
export class MaintenanceRequestCommentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantPrisma: TenantPrismaService,
    private readonly maintenanceRequests: MaintenanceRequestsService,
  ) {}

  /** A reply to the resident, or an internal note. Answers with the request and its whole thread. */
  async addStaffComment(
    requestId: string,
    { body, isInternal }: CreateStaffMaintenanceCommentDTO,
    authorUserId: string,
  ): Promise<StaffMaintenanceRequestDetailResponse> {
    await this.maintenanceRequests.assertRequestInScope(requestId);
    await this.writeComment({ id: requestId }, { body, isInternal, byResident: false, authorUserId });
    return this.maintenanceRequests.getMaintenanceRequest(requestId);
  }

  /** A resident's reply on their own request. The same Idempotency-Key again adds nothing. */
  async addResidentComment(
    author: { residentId: string; userId: string },
    requestId: string,
    { body }: CreateMaintenanceCommentDTO,
    idempotencyKeyHeader?: string,
  ): Promise<MaintenanceRequestDetailResponse> {
    const idempotencyKey = toIdempotencyKey(idempotencyKeyHeader);
    const comment = { body, isInternal: false, byResident: true, authorUserId: author.userId, idempotencyKey };
    try {
      await this.writeComment({ id: requestId, residentId: author.residentId }, comment);
    } catch (error) {
      const isReplay = idempotencyKey !== null && isUniqueViolation(error);
      if (!isReplay) throw error;
    }
    return this.maintenanceRequests.getResidentMaintenanceRequest(author.residentId, requestId);
  }

  /** 404 unless `target` is a request in this organization, and the resident's own when it names one. */
  private async writeComment(target: { id: string; residentId?: string }, comment: NewComment): Promise<void> {
    const organizationId = this.tenantPrisma.organizationId;
    await runInTenantTransaction(this.prisma, organizationId, async (tx) => {
      const request = await tx.maintenanceRequest.findFirst({ where: target, select: { id: true } });
      if (!request) throw new NotFoundException(REQUEST_NOT_FOUND);
      await tx.maintenanceRequestComment.create({ data: { ...comment, organizationId, requestId: request.id } });
    });
  }
}
