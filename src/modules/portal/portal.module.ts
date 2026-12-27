import { Module } from '@nestjs/common';

import { AuditEventsModule } from '../audit-events/audit-events.module';
import { MaintenanceRequestsModule } from '../maintenance-requests/maintenance-requests.module';
import { PaymentDestinationsModule } from '../payment-destinations/payment-destinations.module';
import { PaymentSubmissionsModule } from '../payment-submissions/payment-submissions.module';
import { PrivacyModule } from '../privacy/privacy.module';
import { PortalAnnouncementsController } from './announcements/portal-announcements.controller';
import { PortalAnnouncementsService } from './announcements/portal-announcements.service';
import { PortalController } from './portal.controller';
import { PortalResidenceController } from './residence/portal-residence.controller';
import { PortalResidenceService } from './residence/portal-residence.service';
import { PortalDocumentsService } from './residence/portal-documents.service';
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
  controllers: [PortalController, PortalResidenceController, PortalAnnouncementsController],
  providers: [
    PortalService,
    PortalAccountService,
    PortalResidenceService,
    PortalDocumentsService,
    PortalAnnouncementsService,
    PortalSessionService,
  ],
})
export class PortalModule {}
