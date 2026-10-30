import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';

import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { ChargeItemResponse, ChargeItemsService } from './charge-items.service';
import { CreateChargeItemDTO } from './dto/create-charge-item.dto';
import { UpdateChargeItemDTO } from './dto/update-charge-item.dto';

@Controller('charge-items')
export class ChargeItemsController {
  constructor(private readonly chargeItemsService: ChargeItemsService) {}

  @Post()
  @RequirePermission('settings:manage')
  async createChargeItem(@Body() body: CreateChargeItemDTO): Promise<ChargeItemResponse> {
    return this.chargeItemsService.createChargeItem(body);
  }

  @Get()
  @RequirePermission('bills:view')
  async getAllChargeItems(): Promise<ChargeItemResponse[]> {
    return this.chargeItemsService.getAllChargeItems();
  }

  @Patch(':id')
  @RequirePermission('settings:manage')
  async updateChargeItem(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateChargeItemDTO,
  ): Promise<ChargeItemResponse> {
    return this.chargeItemsService.updateChargeItem(id, body);
  }

  @Delete(':id')
  @RequirePermission('settings:manage')
  async archiveChargeItem(@Param('id', ParseUUIDPipe) id: string): Promise<ChargeItemResponse> {
    return this.chargeItemsService.archiveChargeItem(id);
  }

  @Post(':id/restore')
  @RequirePermission('settings:manage')
  async restoreChargeItem(@Param('id', ParseUUIDPipe) id: string): Promise<ChargeItemResponse> {
    return this.chargeItemsService.restoreChargeItem(id);
  }
}
