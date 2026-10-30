import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';

import { PaginatedResponse } from '../../common/responses/paginated-api.response';
import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { CreateLeaseDTO } from './dto/create-lease.dto';
import { FilterLeasesDTO } from './dto/filter-leases.dto';
import { UpdateLeaseDTO } from './dto/update-lease.dto';
import { LeaseDetail, LeaseListItem, LeaseResponse, LeasesService } from './leases.service';

@Controller('leases')
export class LeasesController {
  constructor(private readonly leasesService: LeasesService) {}

  @Post()
  @RequirePermission('leases:manage')
  async createLease(@Body() body: CreateLeaseDTO): Promise<LeaseListItem> {
    return this.leasesService.createLease(body);
  }

  @Get()
  @RequirePermission('leases:view')
  async getAllLeases(@Query() query: FilterLeasesDTO): Promise<PaginatedResponse<LeaseListItem>> {
    return this.leasesService.getAllLeases(query);
  }

  @Get(':id')
  @RequirePermission('leases:view')
  async getLease(@Param('id', ParseUUIDPipe) id: string): Promise<LeaseDetail> {
    return this.leasesService.getLease(id);
  }

  @Patch(':id')
  @RequirePermission('leases:manage')
  async updateLease(@Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateLeaseDTO): Promise<LeaseListItem> {
    return this.leasesService.updateLease(id, body);
  }

  @Post(':id/terminate')
  @RequirePermission('leases:manage')
  async terminateLease(@Param('id', ParseUUIDPipe) id: string): Promise<LeaseResponse> {
    return this.leasesService.terminateLease(id);
  }
}
