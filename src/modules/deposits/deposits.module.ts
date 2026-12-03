import { Module } from '@nestjs/common';

import { AuditEventsModule } from '../audit-events/audit-events.module';
import { DepositsHeldService } from './deposits-held.service';
import { DepositsController } from './deposits.controller';
import { DepositsService } from './deposits.service';

@Module({
  imports: [AuditEventsModule],
  controllers: [DepositsController],
  providers: [DepositsService, DepositsHeldService],
})
export class DepositsModule {}
