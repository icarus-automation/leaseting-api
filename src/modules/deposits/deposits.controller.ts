import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { toAuditActor } from '../members/member-records';
import { ChangesBriefRecords } from '../morning-briefs/schedule/changes-brief-records.decorator';
import { DepositTransactionsReport, DepositTransactionsService } from './deposit-transactions.service';
import { DepositsHeldReport, DepositsHeldService } from './deposits-held.service';
import { DepositsService, LeaseDepositResponse, ResidentLeaseDeposit } from './deposits.service';
import { ApplyDepositDTO } from './dto/apply-deposit.dto';
import { DepositTransactionsQueryDTO } from './dto/deposit-transactions-query.dto';
import { DepositsHeldQueryDTO } from './dto/deposits-held-query.dto';
import { RefundDepositDTO } from './dto/refund-deposit.dto';

/**
 * A lease's refundable deposits. Deposit bills are raised with
 * POST /leases/:leaseId/deposit/charges (bills) and paid like any bill.
 */
@Controller()
@ChangesBriefRecords()
export class DepositsController {
  constructor(
    private readonly depositsService: DepositsService,
    private readonly depositsHeld: DepositsHeldService,
    private readonly depositTransactions: DepositTransactionsService,
  ) {}

  @Get('leases/:leaseId/deposit')
  @RequirePermission('payments:view')
  async getLeaseDeposit(@Param('leaseId', ParseUUIDPipe) leaseId: string): Promise<LeaseDepositResponse> {
    return this.depositsService.getLeaseDeposit(leaseId);
  }

  @Post('leases/:leaseId/deposit/refunds')
  @RequirePermission('payments:record')
  async refund(
    @Param('leaseId', ParseUUIDPipe) leaseId: string,
    @Body() body: RefundDepositDTO,
    @Session() session: UserSession,
  ): Promise<LeaseDepositResponse> {
    return this.depositsService.refund(leaseId, body, toAuditActor(session));
  }

  @Post('leases/:leaseId/deposit/applications')
  @RequirePermission('payments:record')
  async apply(
    @Param('leaseId', ParseUUIDPipe) leaseId: string,
    @Body() body: ApplyDepositDTO,
    @Session() session: UserSession,
  ): Promise<LeaseDepositResponse> {
    return this.depositsService.apply(leaseId, body, toAuditActor(session));
  }

  @Get('residents/:residentId/deposits')
  @RequirePermission('payments:view')
  async getResidentDeposits(@Param('residentId', ParseUUIDPipe) residentId: string): Promise<ResidentLeaseDeposit[]> {
    return this.depositsService.getResidentDeposits(residentId);
  }

  @Get('reports/deposits-held')
  @RequirePermission('reports:view_deposits')
  async getDepositsHeld(@Query() query: DepositsHeldQueryDTO): Promise<DepositsHeldReport> {
    return this.depositsHeld.getReport(query);
  }

  @Get('reports/deposit-transactions')
  @RequirePermission('reports:view_deposits')
  async getDepositTransactions(@Query() query: DepositTransactionsQueryDTO): Promise<DepositTransactionsReport> {
    return this.depositTransactions.getReport(query);
  }
}
