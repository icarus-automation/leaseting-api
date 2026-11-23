import { Module } from '@nestjs/common';

import { AuditEventsModule } from '../audit-events/audit-events.module';
import { LateFeePostingService } from './late-fee-posting.service';
import { LateFeeRuleController } from './late-fee-rule.controller';
import { LateFeeRuleService } from './late-fee-rule.service';

@Module({
  imports: [AuditEventsModule],
  controllers: [LateFeeRuleController],
  providers: [LateFeeRuleService, LateFeePostingService],
  exports: [LateFeePostingService],
})
export class LateFeesModule {}
