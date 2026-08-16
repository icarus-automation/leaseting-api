import { Module } from '@nestjs/common';

import { FloorsController } from './floors.controller';
import { FloorsService } from './floors.service';
import { PropertiesController } from './properties.controller';
import { PropertiesService } from './properties.service';
import { UnitsController } from './units.controller';
import { UnitsService } from './units.service';

@Module({
  controllers: [PropertiesController, FloorsController, UnitsController],
  providers: [PropertiesService, FloorsService, UnitsService],
})
export class PropertiesModule {}
