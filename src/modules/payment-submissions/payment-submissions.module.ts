import { Module } from '@nestjs/common';

import { AuditEventsModule } from '../audit-events/audit-events.module';
import { PaymentDestinationsModule } from '../payment-destinations/payment-destinations.module';
import { PaymentSubmissionsController } from './payment-submissions.controller';
import { PaymentSubmissionsService } from './payment-submissions.service';

@Module({
  imports: [AuditEventsModule, PaymentDestinationsModule],
  controllers: [PaymentSubmissionsController],
  providers: [PaymentSubmissionsService],
  exports: [PaymentSubmissionsService],
})
export class PaymentSubmissionsModule {}
