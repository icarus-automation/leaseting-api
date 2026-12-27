import {
  BadRequestException,
  Body,
  Controller,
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
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import { buildImageUploadPipe } from '../../common/pipes/image-upload.pipe';
import { toAuditActor } from '../members/member-records';
import { PaginatedResponse } from '../../common/responses/paginated-api.response';
import { OpenRouterService, ReceiptScanResult } from '../../core/ai/openrouter.service';
import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { ChangesBriefRecords } from '../morning-briefs/schedule/changes-brief-records.decorator';
import { BillDetail, BillListItem, BillsService, BillsSummary } from './bills.service';
import { PostDepositChargeDTO } from '../deposits/dto/post-deposit-charge.dto';
import { CancelBillDTO } from './dto/cancel-bill.dto';
import { CreateBillDTO } from './dto/create-bill.dto';
import { FilterBillsDTO } from './dto/filter-bills.dto';
import { UpdateBillDTO } from './dto/update-bill.dto';
import { ManualReminderResult, PaymentRemindersService } from './payment-reminders.service';

@Controller()
@ChangesBriefRecords()
export class BillsController {
  constructor(
    private readonly billsService: BillsService,
    private readonly paymentReminders: PaymentRemindersService,
    private readonly openRouter: OpenRouterService,
    private readonly tenantPrisma: TenantPrismaService,
  ) {}

  @Post('bills/receipt-scan')
  @RequirePermission('bills:manage')
  @UseInterceptors(FileInterceptor('image'))
  async scanReceipt(
    @UploadedFile(buildImageUploadPipe()) image?: Express.Multer.File,
  ): Promise<ReceiptScanResult> {
    if (!image) throw new BadRequestException('Attach the bill photo as "image"');
    return this.openRouter.extractReceipt(image.buffer, image.mimetype);
  }

  @Post('leases/:leaseId/bills')
  @RequirePermission('bills:manage')
  async createBill(
    @Param('leaseId', ParseUUIDPipe) leaseId: string,
    @Body() body: CreateBillDTO,
    @Session() session: UserSession,
  ): Promise<BillListItem> {
    return this.billsService.createBill(leaseId, body, toAuditActor(session));
  }

  /** Bills a refundable deposit on the lease. Its payment is recorded like any bill's and then held. */
  @Post('leases/:leaseId/deposit/charges')
  @RequirePermission('bills:manage')
  async createDepositBill(
    @Param('leaseId', ParseUUIDPipe) leaseId: string,
    @Body() body: PostDepositChargeDTO,
    @Session() session: UserSession,
  ): Promise<BillListItem> {
    return this.billsService.createDepositBill(leaseId, body, toAuditActor(session));
  }

  @Post('ownerships/:ownershipId/bills')
  @RequirePermission('bills:manage')
  async createOwnershipBill(
    @Param('ownershipId', ParseUUIDPipe) ownershipId: string,
    @Body() body: CreateBillDTO,
    @Session() session: UserSession,
  ): Promise<BillListItem> {
    return this.billsService.createOwnershipBill(ownershipId, body, toAuditActor(session));
  }

  @Get('bills')
  @RequirePermission('bills:view')
  async getAllBills(@Query() query: FilterBillsDTO): Promise<PaginatedResponse<BillListItem>> {
    return this.billsService.getAllBills(query);
  }

  @Get('bills/summary')
  @RequirePermission('bills:view')
  async getBillsSummary(): Promise<BillsSummary> {
    return this.billsService.getBillsSummary();
  }

  @Get('bills/:id')
  @RequirePermission('bills:view')
  async getBill(@Param('id', ParseUUIDPipe) id: string): Promise<BillDetail> {
    return this.billsService.getBill(id);
  }

  @Patch('bills/:id')
  @RequirePermission('bills:manage')
  async updateBill(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateBillDTO,
    @Session() session: UserSession,
  ): Promise<BillListItem> {
    return this.billsService.updateBill(id, body, toAuditActor(session));
  }

  @Post('bills/:id/remind')
  @RequirePermission('bills:manage')
  async remindBill(@Param('id', ParseUUIDPipe) id: string): Promise<ManualReminderResult> {
    await this.billsService.assertBillInScope(id);
    return this.paymentReminders.sendManualReminder(this.tenantPrisma.organizationId, id);
  }

  /** Bills are never deleted: a cancelled bill stays on record with its reason. */
  @Post('bills/:id/cancel')
  @RequirePermission('bills:cancel')
  async cancelBill(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CancelBillDTO,
    @Session() session: UserSession,
  ): Promise<BillListItem> {
    return this.billsService.cancelBill(id, body, toAuditActor(session));
  }
}
