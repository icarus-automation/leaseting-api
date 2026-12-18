import { Module } from '@nestjs/common';

import { AuditEventsModule } from '../audit-events/audit-events.module';
import { PaymentDestinationsModule } from '../payment-destinations/payment-destinations.module';
import {
  ParkingPassPaymentsController,
  ParkingPassPricesController,
  ParkingPassesController,
} from './parking-passes.controller';
import { ParkingPassBillingRunService } from './parking-pass-billing-run.service';
import { ParkingPassesService } from './parking-passes.service';

@Module({
  imports: [AuditEventsModule, PaymentDestinationsModule],
  controllers: [ParkingPassesController, ParkingPassPaymentsController, ParkingPassPricesController],
  providers: [ParkingPassesService, ParkingPassBillingRunService],
})
export class ParkingPassesModule {}
