import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';

import { OrgRoles } from '@thallesp/nestjs-better-auth';

import { ChargeItemResponse, ChargeItemsService } from './charge-items.service';
import { CreateChargeItemDTO } from './dto/create-charge-item.dto';
import { UpdateChargeItemDTO } from './dto/update-charge-item.dto';

@Controller('charge-items')
@OrgRoles(['owner', 'admin', 'member'])
export class ChargeItemsController {
  constructor(private readonly chargeItemsService: ChargeItemsService) {}

  @Post()
  async createChargeItem(@Body() body: CreateChargeItemDTO): Promise<ChargeItemResponse> {
    return this.chargeItemsService.createChargeItem(body);
  }

  @Get()
  async getAllChargeItems(): Promise<ChargeItemResponse[]> {
    return this.chargeItemsService.getAllChargeItems();
  }

  @Patch(':id')
  async updateChargeItem(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateChargeItemDTO,
  ): Promise<ChargeItemResponse> {
    return this.chargeItemsService.updateChargeItem(id, body);
  }

  @Delete(':id')
  async archiveChargeItem(@Param('id', ParseUUIDPipe) id: string): Promise<ChargeItemResponse> {
    return this.chargeItemsService.archiveChargeItem(id);
  }

  @Post(':id/restore')
  async restoreChargeItem(@Param('id', ParseUUIDPipe) id: string): Promise<ChargeItemResponse> {
    return this.chargeItemsService.restoreChargeItem(id);
  }
}
