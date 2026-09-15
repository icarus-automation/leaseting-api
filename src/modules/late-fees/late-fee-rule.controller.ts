import { Body, Controller, Get, Patch } from '@nestjs/common';
import { OrgRoles } from '@thallesp/nestjs-better-auth';

import type { UpdateLateFeeRuleDTO } from './dto/update-late-fee-rule.dto';
import { LateFeeRuleResponse, LateFeeRuleService } from './late-fee-rule.service';
import { ParseLateFeeRuleBodyPipe } from './parse-late-fee-rule-body.pipe';

@Controller('late-fee-rule')
@OrgRoles(['owner', 'admin', 'member'])
export class LateFeeRuleController {
  constructor(private readonly lateFeeRuleService: LateFeeRuleService) {}

  @Get()
  async getLateFeeRule(): Promise<LateFeeRuleResponse> {
    return this.lateFeeRuleService.getLateFeeRule();
  }

  @Patch()
  async updateLateFeeRule(
    @Body(ParseLateFeeRuleBodyPipe) body: UpdateLateFeeRuleDTO,
  ): Promise<LateFeeRuleResponse> {
    return this.lateFeeRuleService.updateLateFeeRule(body);
  }
}
