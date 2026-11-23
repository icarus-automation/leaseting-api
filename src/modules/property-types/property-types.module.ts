import { Module } from '@nestjs/common';

import { AuditEventsModule } from '../audit-events/audit-events.module';
import { PropertyTypesController } from './property-types.controller';
import { PropertyTypesService } from './property-types.service';

@Module({
  imports: [AuditEventsModule],
  controllers: [PropertyTypesController],
  providers: [PropertyTypesService],
})
export class PropertyTypesModule {}
