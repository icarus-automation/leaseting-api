import { Module } from '@nestjs/common';

import { LateFeePostingService } from './late-fee-posting.service';
import { LateFeeRuleController } from './late-fee-rule.controller';
import { LateFeeRuleService } from './late-fee-rule.service';

@Module({
  controllers: [LateFeeRuleController],
  providers: [LateFeeRuleService, LateFeePostingService],
  exports: [LateFeePostingService],
})
export class LateFeesModule {}
