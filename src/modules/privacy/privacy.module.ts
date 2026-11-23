import { Module } from '@nestjs/common';

import { AuditEventsModule } from '../audit-events/audit-events.module';
import { PrivacyConsentsService } from './privacy-consents.service';
import { PrivacyNoticesController, PublicPrivacyNoticesController } from './privacy-notices.controller';
import { PrivacyNoticesService } from './privacy-notices.service';
import { ResidentPrivacyConsentsController } from './resident-privacy-consents.controller';

@Module({
  imports: [AuditEventsModule],
  controllers: [PrivacyNoticesController, PublicPrivacyNoticesController, ResidentPrivacyConsentsController],
  providers: [PrivacyNoticesService, PrivacyConsentsService],
  exports: [PrivacyNoticesService, PrivacyConsentsService],
})
export class PrivacyModule {}
