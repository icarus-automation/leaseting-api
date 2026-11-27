import { Module } from '@nestjs/common';

import { MediaModule } from '../../core/media/media.module';
import { AuditEventsModule } from '../audit-events/audit-events.module';
import { FloorsController } from './floors.controller';
import { FloorsService } from './floors.service';
import { PropertiesController } from './properties.controller';
import { PropertiesService } from './properties.service';
import { UnitsController } from './units.controller';
import { UnitsService } from './units.service';

@Module({
  imports: [AuditEventsModule, MediaModule],
  controllers: [PropertiesController, FloorsController, UnitsController],
  providers: [PropertiesService, FloorsService, UnitsService],
})
export class PropertiesModule {}
