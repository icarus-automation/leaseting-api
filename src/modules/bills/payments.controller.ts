import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';

import { buildOptionalDocumentUploadPipe } from '../../common/pipes/document-upload.pipe';
import { CreatePaymentDTO } from './dto/create-payment.dto';
import { PaymentResponse, PaymentsService } from './payments.service';

// Creation/listing nest under the owning bill; deletion is flat (RLS already
// bound the row to the caller's tenant).
@Controller()
export class PaymentsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  @Post('bills/:billId/payments')
  @UseInterceptors(FileInterceptor('receipt'))
  async recordPayment(
    @Param('billId', ParseUUIDPipe) billId: string,
    @Body() body: CreatePaymentDTO,
    @UploadedFile(buildOptionalDocumentUploadPipe()) receipt?: Express.Multer.File,
  ): Promise<PaymentResponse> {
    return this.paymentsService.recordPayment(billId, body, receipt);
  }

  @Get('bills/:billId/payments')
  async getBillPayments(@Param('billId', ParseUUIDPipe) billId: string): Promise<PaymentResponse[]> {
    return this.paymentsService.getBillPayments(billId);
  }

  @Delete('payments/:id')
  async deletePayment(@Param('id', ParseUUIDPipe) id: string): Promise<PaymentResponse> {
    return this.paymentsService.deletePayment(id);
  }
}
