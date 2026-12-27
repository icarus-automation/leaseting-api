import {
  Body,
  Controller,
  Get,
  Headers,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';
import type { Response } from 'express';

import { buildOptionalProofImageUploadPipe } from '../../common/pipes/proof-image-upload.pipe';
import { streamPrivateObject } from '../../common/utils/private-object.util';
import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { toAuditActor } from '../members/member-records';
import { ChangesBriefRecords } from '../morning-briefs/schedule/changes-brief-records.decorator';
import { CreatePaymentDTO } from './dto/create-payment.dto';
import { VoidPaymentDTO } from './dto/void-payment.dto';
import { PaymentResponse, PaymentsService } from './payments.service';

@Controller()
@ChangesBriefRecords()
export class PaymentsController {
  constructor(
    private readonly paymentsService: PaymentsService,
    private readonly storage: R2StorageService,
  ) {}

  @Post('bills/:billId/payments')
  @RequirePermission('payments:record')
  @UseInterceptors(FileInterceptor('receipt'))
  async recordPayment(
    @Param('billId', ParseUUIDPipe) billId: string,
    @Body() body: CreatePaymentDTO,
    @Session() session: UserSession,
    @UploadedFile(buildOptionalProofImageUploadPipe()) receipt?: Express.Multer.File,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<PaymentResponse> {
    return this.paymentsService.recordPayment(
      billId,
      body,
      session.user.id,
      receipt,
      toAuditActor(session),
      idempotencyKey,
    );
  }

  @Get('bills/:billId/payments')
  @RequirePermission('payments:view')
  async getBillPayments(@Param('billId', ParseUUIDPipe) billId: string): Promise<PaymentResponse[]> {
    return this.paymentsService.getBillPayments(billId);
  }

  @Get('payments/:id/proof')
  @RequirePermission('payments:view')
  async getPaymentProof(
    @Param('id', ParseUUIDPipe) id: string,
    @Res() res: Response,
  ): Promise<void> {
    const payment = await this.paymentsService.getPayment(id);
    if (!payment.receiptKey) throw new NotFoundException('Proof not found');
    await streamPrivateObject(this.storage, payment.receiptKey, res);
  }

  @Post('payments/:id/void')
  @RequirePermission('payments:void')
  async voidPayment(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: VoidPaymentDTO,
    @Session() session: UserSession,
  ): Promise<PaymentResponse> {
    return this.paymentsService.voidPayment(id, body, session.user.id, toAuditActor(session));
  }
}
