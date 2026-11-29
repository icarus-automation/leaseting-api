import { Module } from '@nestjs/common';

import { OrganizationAuthService } from '../../core/auth/organization-auth.service';
import { StorageModule } from '../../core/storage/storage.module';
import { AuditEventsModule } from '../audit-events/audit-events.module';
import { LeaseRiskService } from '../leases/risk/lease-risk.service';
import { ResidentAccountsController } from './resident-accounts.controller';
import { ResidentAccountsService } from './resident-accounts.service';
import { ResidentDocumentsController } from './resident-documents.controller';
import { ResidentDocumentsService } from './resident-documents.service';
import { ResidentsController } from './residents.controller';
import { ResidentsService } from './residents.service';

@Module({
  imports: [StorageModule, AuditEventsModule],
  controllers: [ResidentsController, ResidentDocumentsController, ResidentAccountsController],
  providers: [ResidentsService, ResidentDocumentsService, ResidentAccountsService, LeaseRiskService, OrganizationAuthService],
})
export class ResidentsModule {}
