import { Module } from '@nestjs/common';

import { AuditEventsModule } from '../audit-events/audit-events.module';
import { MaintenanceRequestsModule } from '../maintenance-requests/maintenance-requests.module';
import { PaymentDestinationsModule } from '../payment-destinations/payment-destinations.module';
import { PaymentSubmissionsModule } from '../payment-submissions/payment-submissions.module';
import { PrivacyModule } from '../privacy/privacy.module';
import { PortalController } from './portal.controller';
import { PortalService } from './portal.service';
import { PortalAccountService } from './portal-account.service';
import { PortalSessionService } from './portal-session.service';

@Module({
  imports: [
    PaymentSubmissionsModule,
    PaymentDestinationsModule,
    MaintenanceRequestsModule,
    PrivacyModule,
    AuditEventsModule,
  ],
  controllers: [PortalController],
  providers: [PortalService, PortalAccountService, PortalSessionService],
})
export class PortalModule {}
