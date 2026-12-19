import { Module } from '@nestjs/common';

import { AuditEventsModule } from '../audit-events/audit-events.module';
import { DepositTransactionsService } from './deposit-transactions.service';
import { DepositsHeldService } from './deposits-held.service';
import { DepositsController } from './deposits.controller';
import { DepositsService } from './deposits.service';

@Module({
  imports: [AuditEventsModule],
  controllers: [DepositsController],
  providers: [DepositsService, DepositsHeldService, DepositTransactionsService],
})
export class DepositsModule {}
