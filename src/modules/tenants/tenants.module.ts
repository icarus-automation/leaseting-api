import { Module } from '@nestjs/common';

import { StorageModule } from '../../core/storage/storage.module';
import { LeaseRiskService } from '../leases/risk/lease-risk.service';
import { TenantAccountsController } from './tenant-accounts.controller';
import { TenantAccountsService } from './tenant-accounts.service';
import { TenantDocumentsController } from './tenant-documents.controller';
import { TenantDocumentsService } from './tenant-documents.service';
import { TenantsController } from './tenants.controller';
import { TenantsService } from './tenants.service';

@Module({
  imports: [StorageModule],
  controllers: [TenantsController, TenantDocumentsController, TenantAccountsController],
  providers: [TenantsService, TenantDocumentsService, TenantAccountsService, LeaseRiskService],
})
export class TenantsModule {}
