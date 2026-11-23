import { Module } from '@nestjs/common';

import { MaintenanceRequestsModule } from '../maintenance-requests/maintenance-requests.module';
import { PaymentDestinationsModule } from '../payment-destinations/payment-destinations.module';
import { PaymentSubmissionsModule } from '../payment-submissions/payment-submissions.module';
import { PrivacyModule } from '../privacy/privacy.module';
import { PortalController } from './portal.controller';
import { PortalService } from './portal.service';
import { PortalSessionService } from './portal-session.service';

@Module({
  imports: [PaymentSubmissionsModule, PaymentDestinationsModule, MaintenanceRequestsModule, PrivacyModule],
  controllers: [PortalController],
  providers: [PortalService, PortalSessionService],
})
export class PortalModule {}
