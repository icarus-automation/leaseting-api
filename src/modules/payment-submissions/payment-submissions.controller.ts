import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';
import type { Response } from 'express';

import { PaginatedResponse } from '../../common/responses/paginated-api.response';
import { streamPrivateObject } from '../../common/utils/private-object.util';
import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { toAuditActor } from '../members/member-records';
import { ChangesBriefRecords } from '../morning-briefs/schedule/changes-brief-records.decorator';
import { FilterPaymentSubmissionsDTO } from './dto/filter-payment-submissions.dto';
import { RejectPaymentSubmissionDTO } from './dto/reject-payment-submission.dto';
import {
  PaymentSubmissionResponse,
  PaymentSubmissionsService,
} from './payment-submissions.service';

@Controller('payment-submissions')
@ChangesBriefRecords()
export class PaymentSubmissionsController {
  constructor(
    private readonly submissions: PaymentSubmissionsService,
    private readonly storage: R2StorageService,
  ) {}

  @Get()
  @RequirePermission('payment_submissions:view')
  async getAllSubmissions(
    @Query() query: FilterPaymentSubmissionsDTO,
  ): Promise<PaginatedResponse<PaymentSubmissionResponse>> {
    return this.submissions.getAllSubmissions(query);
  }

  @Get('pending-count')
  @RequirePermission('payment_submissions:view')
  async getPendingCount(): Promise<{ pendingCount: number }> {
    return this.submissions.getPendingCount();
  }

  @Get(':id')
  @RequirePermission('payment_submissions:view')
  async getSubmission(@Param('id', ParseUUIDPipe) id: string): Promise<PaymentSubmissionResponse> {
    return this.submissions.getSubmissionDetail(id);
  }

  @Get(':id/proof')
  @RequirePermission('payment_submissions:view')
  async getSubmissionProof(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response): Promise<void> {
    const submission = await this.submissions.getSubmission(id);
    await streamPrivateObject(this.storage, submission.proofKey, res);
  }

  @Post(':id/approve')
  @RequirePermission('payment_submissions:review')
  async approveSubmission(
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
  ): Promise<PaymentSubmissionResponse> {
    return this.submissions.approveSubmission(id, session.user.id, toAuditActor(session));
  }

  @Post(':id/reject')
  @RequirePermission('payment_submissions:review')
  async rejectSubmission(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: RejectPaymentSubmissionDTO,
    @Session() session: UserSession,
  ): Promise<PaymentSubmissionResponse> {
    return this.submissions.rejectSubmission(id, body.reason, session.user.id, toAuditActor(session));
  }
}
