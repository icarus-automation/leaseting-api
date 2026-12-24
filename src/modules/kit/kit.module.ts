import { Module } from '@nestjs/common';

import { AiModule } from '../../core/ai/ai.module';
import { BillsModule } from '../bills/bills.module';
import { KitBillDraftService } from './actions/bill-draft.service';
import { KitActionProposalsController } from './actions/kit-action-proposals.controller';
import { KitActionProposalsService } from './actions/kit-action-proposals.service';
import { KitChatController } from './chat/kit-chat.controller';
import { KitChatService } from './chat/kit-chat.service';
import { KitDataService } from './data/kit-data.service';
import { KitDocsService } from './docs/kit-docs.service';
import { KitDocumentsController } from './documents/kit-documents.controller';
import { KitDocumentStoreService } from './documents/kit-document-store.service';
import { KitDocumentService } from './documents/kit-document.service';
import { KitEventsController } from './events/kit-events.controller';
import { KitService } from './events/kit-events.service';
import { KitQueryController } from './query/kit-query.controller';
import { GridReferenceCacheService } from './query/grid-reference-cache.service';
import { KitQueryService } from './query/kit-query.service';
import { KitRulesController } from './rules/kit-rules.controller';
import { KitResidentsController } from './residents/kit-residents.controller';
import { KitResidentsService } from './residents/kit-residents.service';
import { KitRulesService } from './rules/kit-rules.service';
import { KitUsageController } from './usage/kit-usage.controller';
import { KitUsageService } from './usage/kit-usage.service';

@Module({
  imports: [AiModule, BillsModule],
  controllers: [
    KitEventsController,
    KitChatController,
    KitDocumentsController,
    KitQueryController,
    KitUsageController,
    KitRulesController,
    KitResidentsController,
    KitActionProposalsController,
  ],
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
    KitResidentsService,
    KitDocsService,
    KitBillDraftService,
    KitActionProposalsService,
  ],
})
export class KitModule {}
