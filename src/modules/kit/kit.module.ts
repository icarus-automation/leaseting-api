import { Module } from '@nestjs/common';

import { AiModule } from '../../core/ai/ai.module';
import { KitDataService } from './data/kit-data.service';
import { KitDocumentStoreService } from './documents/kit-document-store.service';
import { KitDocumentService } from './documents/kit-document.service';
import { KitChatService } from './kit-chat.service';
import { KitRulesService } from './kit-rules.service';
import { KitUsageService } from './kit-usage.service';
import { GridReferenceCacheService } from './query/grid-reference-cache.service';
import { KitQueryService } from './query/kit-query.service';
import { KitController } from './kit.controller';
import { KitService } from './kit.service';

@Module({
  imports: [AiModule],
  controllers: [KitController],
  providers: [
    KitService,
    KitChatService,
    KitRulesService,
    KitUsageService,
    KitDocumentService,
    KitDocumentStoreService,
    KitDataService,
    KitQueryService,
    GridReferenceCacheService,
  ],
})
export class KitModule {}
