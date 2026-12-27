import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';

import { AiModule } from '../../core/ai/ai.module';
import { AuditEventsModule } from '../audit-events/audit-events.module';
import { MorningBriefGenerator } from './brief/morning-brief-generator.service';
import { MorningBriefSettingsService } from './morning-brief-settings.service';
import { MorningBriefsController } from './morning-briefs.controller';
import { MorningBriefsService } from './morning-briefs.service';
import { BriefRecordsInterceptor } from './schedule/brief-records.interceptor';
import { MorningBriefRefresher } from './schedule/morning-brief-refresher.service';
import { MorningBriefScheduler } from './schedule/morning-brief.scheduler';

@Module({
  imports: [AiModule, AuditEventsModule],
  controllers: [MorningBriefsController],
  providers: [
    MorningBriefGenerator,
    MorningBriefScheduler,
    MorningBriefRefresher,
    MorningBriefsService,
    MorningBriefSettingsService,
    { provide: APP_INTERCEPTOR, useClass: BriefRecordsInterceptor },
  ],
})
export class MorningBriefsModule {}
