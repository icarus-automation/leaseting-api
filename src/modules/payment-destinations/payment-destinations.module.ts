import { Module } from '@nestjs/common';

import { AuditEventsModule } from '../audit-events/audit-events.module';
import { PaymentDestinationsController } from './payment-destinations.controller';
import { PaymentDestinationsService } from './payment-destinations.service';

@Module({
  imports: [AuditEventsModule],
  controllers: [PaymentDestinationsController],
  providers: [PaymentDestinationsService],
  exports: [PaymentDestinationsService],
})
export class PaymentDestinationsModule {}
