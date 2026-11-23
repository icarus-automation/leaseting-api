import { Module } from '@nestjs/common';

import { AuditEventsModule } from '../audit-events/audit-events.module';
import { ChargeItemsController } from './charge-items.controller';
import { ChargeItemsService } from './charge-items.service';

@Module({
  imports: [AuditEventsModule],
  controllers: [ChargeItemsController],
  providers: [ChargeItemsService],
})
export class ChargeItemsModule {}
