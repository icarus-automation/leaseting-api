import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { toAuditActor } from '../members/member-records';
import { ChargeItemResponse, ChargeItemsService } from './charge-items.service';
import { CreateChargeItemDTO } from './dto/create-charge-item.dto';
import { UpdateChargeItemDTO } from './dto/update-charge-item.dto';

@Controller('charge-items')
export class ChargeItemsController {
  constructor(private readonly chargeItemsService: ChargeItemsService) {}

  @Post()
  @RequirePermission('billing_setup:manage')
  async createChargeItem(
    @Body() body: CreateChargeItemDTO,
    @Session() session: UserSession,
  ): Promise<ChargeItemResponse> {
    return this.chargeItemsService.createChargeItem(body, toAuditActor(session));
  }

  @Get()
  @RequirePermission('bills:view')
  async getAllChargeItems(): Promise<ChargeItemResponse[]> {
    return this.chargeItemsService.getAllChargeItems();
  }

  @Patch(':id')
  @RequirePermission('billing_setup:manage')
  async updateChargeItem(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateChargeItemDTO,
    @Session() session: UserSession,
  ): Promise<ChargeItemResponse> {
    return this.chargeItemsService.updateChargeItem(id, body, toAuditActor(session));
  }

  @Delete(':id')
  @RequirePermission('billing_setup:manage')
  async archiveChargeItem(
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
  ): Promise<ChargeItemResponse> {
    return this.chargeItemsService.archiveChargeItem(id, toAuditActor(session));
  }

  @Post(':id/restore')
  @RequirePermission('billing_setup:manage')
  async restoreChargeItem(@Param('id', ParseUUIDPipe) id: string): Promise<ChargeItemResponse> {
    return this.chargeItemsService.restoreChargeItem(id);
  }
}
