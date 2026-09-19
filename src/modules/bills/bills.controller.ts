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
import { OrgRoles } from '@thallesp/nestjs-better-auth';
import { FileInterceptor } from '@nestjs/platform-express';

import { buildImageUploadPipe } from '../../common/pipes/image-upload.pipe';
import { PaginatedResponse } from '../../common/responses/paginated-api.response';
import { OpenRouterService, ReceiptScanResult } from '../../core/ai/openrouter.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { BillDetail, BillListItem, BillResponse, BillsService, BillsSummary } from './bills.service';
import { CreateBillDTO } from './dto/create-bill.dto';
import { FilterBillsDTO } from './dto/filter-bills.dto';
import { UpdateBillDTO } from './dto/update-bill.dto';
import { ManualReminderResult, PaymentRemindersService } from './payment-reminders.service';

@Controller()
@OrgRoles(['owner', 'admin', 'member'])
export class BillsController {
  constructor(
    private readonly billsService: BillsService,
    private readonly paymentReminders: PaymentRemindersService,
    private readonly openRouter: OpenRouterService,
    private readonly tenantPrisma: TenantPrismaService,
  ) {}

  @Post('bills/receipt-scan')
  @UseInterceptors(FileInterceptor('image'))
  async scanReceipt(
    @UploadedFile(buildImageUploadPipe()) image?: Express.Multer.File,
  ): Promise<ReceiptScanResult> {
    if (!image) throw new BadRequestException('Attach the bill photo as "image"');
    return this.openRouter.extractReceipt(image.buffer, image.mimetype);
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

  @Post('bills/:id/remind')
  async remindBill(@Param('id', ParseUUIDPipe) id: string): Promise<ManualReminderResult> {
    return this.paymentReminders.sendManualReminder(this.tenantPrisma.organizationId, id);
  }

  @Delete('bills/:id')
  async deleteBill(@Param('id', ParseUUIDPipe) id: string): Promise<BillResponse> {
    return this.billsService.deleteBill(id);
  }
}
