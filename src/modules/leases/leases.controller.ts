import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import { PaginatedResponse } from '../../common/responses/paginated-api.response';
import { toAuditActor } from '../members/member-records';
import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { CreateLeaseDTO } from './dto/create-lease.dto';
import { FilterLeasesDTO } from './dto/filter-leases.dto';
import { UpdateLeaseLateFeesDTO } from './dto/update-lease-late-fees.dto';
import { UpdateLeaseDTO } from './dto/update-lease.dto';
import type { LeaseLateFeesResponse } from './lease-late-fees';
import { LeaseDetail, LeaseListItem, LeaseResponse, LeasesService } from './leases.service';

@Controller('leases')
export class LeasesController {
  constructor(private readonly leasesService: LeasesService) {}

  @Post()
  @RequirePermission('leases:manage')
  async createLease(@Body() body: CreateLeaseDTO, @Session() session: UserSession): Promise<LeaseListItem> {
    return this.leasesService.createLease(body, toAuditActor(session));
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
  async updateLease(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateLeaseDTO,
    @Session() session: UserSession,
  ): Promise<LeaseListItem> {
    return this.leasesService.updateLease(id, body, toAuditActor(session));
  }

  @Put(':id/late-fees')
  @RequirePermission('leases:manage')
  async updateLateFees(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateLeaseLateFeesDTO,
    @Session() session: UserSession,
  ): Promise<LeaseLateFeesResponse> {
    return this.leasesService.updateLateFees(id, body, toAuditActor(session));
  }

  @Post(':id/terminate')
  @RequirePermission('leases:manage')
  async terminateLease(
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
  ): Promise<LeaseResponse> {
    return this.leasesService.terminateLease(id, toAuditActor(session));
  }
}
