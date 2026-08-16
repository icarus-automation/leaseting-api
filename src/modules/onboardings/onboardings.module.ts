import { Module } from '@nestjs/common';

import { OnboardingsController } from './onboardings.controller';
import { OnboardingsService } from './onboardings.service';

@Module({
  controllers: [OnboardingsController],
  providers: [OnboardingsService],
})
export class OnboardingsModule {}
