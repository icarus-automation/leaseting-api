import { Module } from '@nestjs/common';

import { AuditEventsModule } from '../audit-events/audit-events.module';
import { PaymentDestinationsModule } from '../payment-destinations/payment-destinations.module';
import { PrivacyModule } from '../privacy/privacy.module';
import { OnboardingsController } from './onboardings.controller';
import { OnboardingsService } from './onboardings.service';

@Module({
  imports: [PaymentDestinationsModule, AuditEventsModule, PrivacyModule],
  controllers: [OnboardingsController],
  providers: [OnboardingsService],
})
export class OnboardingsModule {}
