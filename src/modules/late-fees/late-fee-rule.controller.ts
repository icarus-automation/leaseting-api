import { Body, Controller, Get, Patch } from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { toAuditActor } from '../members/member-records';
import type { UpdateLateFeeRuleDTO } from './dto/update-late-fee-rule.dto';
import { LateFeeRuleResponse, LateFeeRuleService } from './late-fee-rule.service';
import { ParseLateFeeRuleBodyPipe } from './parse-late-fee-rule-body.pipe';

@Controller('late-fee-rule')
export class LateFeeRuleController {
  constructor(private readonly lateFeeRuleService: LateFeeRuleService) {}

  @Get()
  @RequirePermission('bills:view')
  async getLateFeeRule(): Promise<LateFeeRuleResponse> {
    return this.lateFeeRuleService.getLateFeeRule();
  }

  @Patch()
  @RequirePermission('billing_setup:manage')
  async updateLateFeeRule(
    @Body(ParseLateFeeRuleBodyPipe) body: UpdateLateFeeRuleDTO,
    @Session() session: UserSession,
  ): Promise<LateFeeRuleResponse> {
    return this.lateFeeRuleService.updateLateFeeRule(body, toAuditActor(session));
  }
}
