import { Module } from '@nestjs/common';

import { AuditEventsModule } from '../audit-events/audit-events.module';
import { LeasesController } from './leases.controller';
import { LeasesService } from './leases.service';

@Module({
  imports: [AuditEventsModule],
  controllers: [LeasesController],
  providers: [LeasesService],
})
export class LeasesModule {}
