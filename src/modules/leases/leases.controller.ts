import { Body, Controller, Get, Inject, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { REQUEST } from '@nestjs/core';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import { PaginatedResponse } from '../../common/responses/paginated-api.response';
import { toAuditActor } from '../members/member-records';
import { AccessContextService } from '../../core/auth/access-context.service';
import type { RequestWithSession } from '../../core/auth/access-context.service';
import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { ChangesBriefRecords } from '../morning-briefs/schedule/changes-brief-records.decorator';
import { CreateLeaseDTO } from './dto/create-lease.dto';
import { FilterLeasesDTO } from './dto/filter-leases.dto';
import { UpdateLeaseLateFeesDTO } from './dto/update-lease-late-fees.dto';
import { UpdateLeaseDTO } from './dto/update-lease.dto';
import type { LeaseLateFeesResponse } from './lease-late-fees';
import {
  LeaseDetail,
  LeaseListItem,
  LeaseListRow,
  LeaseMoveOutSummary,
  LeaseResponse,
  LeasesService,
} from './leases.service';

@Controller('leases')
@ChangesBriefRecords()
export class LeasesController {
  constructor(
    @Inject(REQUEST) private readonly request: RequestWithSession,
    private readonly access: AccessContextService,
    private readonly leasesService: LeasesService,
  ) {}

  @Post()
  @RequirePermission('leases:manage')
  async createLease(@Body() body: CreateLeaseDTO, @Session() session: UserSession): Promise<LeaseListItem> {
    return this.leasesService.createLease(body, toAuditActor(session));
  }

  @Get()
  @RequirePermission('leases:view')
  async getAllLeases(@Query() query: FilterLeasesDTO): Promise<PaginatedResponse<LeaseListRow>> {
    const { permissions } = await this.access.resolve(this.request);
    return this.leasesService.getAllLeases(query, { canViewDeposits: permissions.includes('payments:view') });
  }

  @Get(':id')
  @RequirePermission('leases:view')
  async getLease(@Param('id', ParseUUIDPipe) id: string): Promise<LeaseDetail> {
    return this.leasesService.getLease(id);
  }

  @Get(':id/move-out')
  @RequirePermission('leases:manage')
  async getMoveOutSummary(@Param('id', ParseUUIDPipe) id: string): Promise<LeaseMoveOutSummary> {
    return this.leasesService.getMoveOutSummary(id);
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
