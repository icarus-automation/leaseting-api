import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';

import { OrgRoles } from '@thallesp/nestjs-better-auth';

import { PaginatedResponse } from '../../common/responses/paginated-api.response';
import { CreateLeaseDTO } from './dto/create-lease.dto';
import { FilterLeasesDTO } from './dto/filter-leases.dto';
import { UpdateLeaseDTO } from './dto/update-lease.dto';
import { LeaseDetail, LeaseListItem, LeaseResponse, LeasesService } from './leases.service';

// No DELETE: leases are financial history. Early exits go through terminate.
@Controller('leases')
@OrgRoles(['owner', 'admin', 'member'])
export class LeasesController {
  constructor(private readonly leasesService: LeasesService) {}

  @Post()
  async createLease(@Body() body: CreateLeaseDTO): Promise<LeaseListItem> {
    return this.leasesService.createLease(body);
  }

  @Get()
  async getAllLeases(@Query() query: FilterLeasesDTO): Promise<PaginatedResponse<LeaseListItem>> {
    return this.leasesService.getAllLeases(query);
  }

  @Get(':id')
  async getLease(@Param('id', ParseUUIDPipe) id: string): Promise<LeaseDetail> {
    return this.leasesService.getLease(id);
  }

  @Patch(':id')
  async updateLease(@Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateLeaseDTO): Promise<LeaseListItem> {
    return this.leasesService.updateLease(id, body);
  }

  @Post(':id/terminate')
  async terminateLease(@Param('id', ParseUUIDPipe) id: string): Promise<LeaseResponse> {
    return this.leasesService.terminateLease(id);
  }
}
