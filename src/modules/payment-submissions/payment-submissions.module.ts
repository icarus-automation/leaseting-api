import { Module } from '@nestjs/common';

import { AuditEventsModule } from '../audit-events/audit-events.module';
import { PaymentSubmissionsController } from './payment-submissions.controller';
import { PaymentSubmissionsService } from './payment-submissions.service';

@Module({
  imports: [AuditEventsModule],
  controllers: [PaymentSubmissionsController],
  providers: [PaymentSubmissionsService],
  exports: [PaymentSubmissionsService],
})
export class PaymentSubmissionsModule {}
