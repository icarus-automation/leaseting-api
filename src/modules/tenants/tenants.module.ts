import { Module } from '@nestjs/common';

import { StorageModule } from '../../core/storage/storage.module';
import { TenantDocumentsController } from './tenant-documents.controller';
import { TenantDocumentsService } from './tenant-documents.service';
import { TenantsController } from './tenants.controller';
import { TenantsService } from './tenants.service';

@Module({
  imports: [StorageModule],
  controllers: [TenantsController, TenantDocumentsController],
  providers: [TenantsService, TenantDocumentsService],
})
export class TenantsModule {}
