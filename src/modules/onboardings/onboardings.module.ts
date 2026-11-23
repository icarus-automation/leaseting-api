import { Module } from '@nestjs/common';

import { PaymentDestinationsModule } from '../payment-destinations/payment-destinations.module';
import { OnboardingsController } from './onboardings.controller';
import { OnboardingsService } from './onboardings.service';

@Module({
  imports: [PaymentDestinationsModule],
  controllers: [OnboardingsController],
  providers: [OnboardingsService],
})
export class OnboardingsModule {}
