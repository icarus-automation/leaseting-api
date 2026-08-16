import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';

import { buildImageUploadPipe } from '../../common/pipes/image-upload.pipe';
import { PaginatedResponse } from '../../common/responses/paginated-api.response';
import { OpenRouterService, ReceiptScanResult } from '../../core/ai/openrouter.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { BillDetail, BillListItem, BillResponse, BillsService, BillsSummary } from './bills.service';
import { CreateBillDTO } from './dto/create-bill.dto';
import { FilterBillsDTO } from './dto/filter-bills.dto';
import { UpdateBillDTO } from './dto/update-bill.dto';
import { CreateUtilityRunDTO, PreviewUtilityRunDTO } from './dto/utility-run.dto';
import { ManualReminderResult, PaymentRemindersService } from './payment-reminders.service';
import { PaymentResponse, PaymentsService } from './payments.service';
import { RentBillingService, RentRunResult } from './rent-billing.service';
import { UtilityRunPreviewRow, UtilityRunResult, UtilityRunsService } from './utility-runs.service';

// Creation nests under the owning lease; single-bill operations are flat
// (org scoping + RLS already bound the rows to the caller's tenant).
@Controller()
export class BillsController {
  constructor(
    private readonly billsService: BillsService,
    private readonly paymentsService: PaymentsService,
    private readonly rentBilling: RentBillingService,
    private readonly paymentReminders: PaymentRemindersService,
    private readonly utilityRuns: UtilityRunsService,
    private readonly openRouter: OpenRouterService,
    private readonly tenantPrisma: TenantPrismaService,
  ) {}

  /**
   * OCR a provider bill photo into prefill values. 501 when OPENROUTER_API_KEY
   * is unset. Nothing is saved — staff verify every extracted field.
   */
  @Post('bills/receipt-scan')
  @UseInterceptors(FileInterceptor('image'))
  async scanReceipt(
    @UploadedFile(buildImageUploadPipe()) image?: Express.Multer.File,
  ): Promise<ReceiptScanResult> {
    if (!image) throw new BadRequestException('Attach the bill photo as "image"');
    return this.openRouter.extractReceipt(image.buffer, image.mimetype);
  }

  /** Manual trigger for the daily rent generation — same idempotent run. */
  @Post('bills/rent-run')
  async runRentBilling(): Promise<RentRunResult> {
    return this.rentBilling.runForOrganization(this.tenantPrisma.organizationId);
  }

  /** Rows for the utility billing run: active leases + carried-over readings. */
  @Get('bills/utility-run/preview')
  async previewUtilityRun(@Query() query: PreviewUtilityRunDTO): Promise<UtilityRunPreviewRow[]> {
    return this.utilityRuns.previewRun(query);
  }

  @Post('bills/utility-run')
  async createUtilityRun(@Body() body: CreateUtilityRunDTO): Promise<UtilityRunResult> {
    return this.utilityRuns.createRun(body);
  }

  @Post('leases/:leaseId/bills')
  async createBill(
    @Param('leaseId', ParseUUIDPipe) leaseId: string,
    @Body() body: CreateBillDTO,
  ): Promise<BillListItem> {
    return this.billsService.createBill(leaseId, body);
  }

  @Get('bills')
  async getAllBills(@Query() query: FilterBillsDTO): Promise<PaginatedResponse<BillListItem>> {
    return this.billsService.getAllBills(query);
  }

  // Declared before bills/:id so "summary" never reaches the UUID pipe.
  @Get('bills/summary')
  async getBillsSummary(): Promise<BillsSummary> {
    return this.billsService.getBillsSummary();
  }

  @Get('bills/:id')
  async getBill(@Param('id', ParseUUIDPipe) id: string): Promise<BillDetail> {
    return this.billsService.getBill(id);
  }

  @Patch('bills/:id')
  async updateBill(@Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateBillDTO): Promise<BillListItem> {
    return this.billsService.updateBill(id, body);
  }

  // One-click settle kept for the dashboard: records a cash payment for the
  // remaining balance instead of blindly flipping the status.
  @Post('bills/:id/pay')
  async markBillPaid(@Param('id', ParseUUIDPipe) id: string): Promise<PaymentResponse> {
    return this.paymentsService.settleBill(id);
  }

  /**
   * Text this bill's tenant now, from a collections report, instead of waiting
   * for the 09:00 ladder. Costs a real SMS credit and reaches a real person —
   * the caller is expected to have confirmed with the operator first.
   */
  @Post('bills/:id/remind')
  async remindBill(@Param('id', ParseUUIDPipe) id: string): Promise<ManualReminderResult> {
    return this.paymentReminders.sendManualReminder(this.tenantPrisma.organizationId, id);
  }

  @Delete('bills/:id')
  async deleteBill(@Param('id', ParseUUIDPipe) id: string): Promise<BillResponse> {
    return this.billsService.deleteBill(id);
  }
}
