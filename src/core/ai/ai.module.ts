import { Module } from '@nestjs/common';

import { AiModelRegistry } from './ai-model.registry';
import { AiService } from './ai.service';
import { AiUsageService } from './ai-usage.service';
import { OpenRouterService } from './openrouter.service';

/**
 * OpenRouterService stays alongside AiService rather than folding into it:
 * receipt scanning is a vision call with a fixed provider-side JSON schema and
 * no conversation, which shares nothing with Kit's text pipeline but the word
 * "AI". Merging them would mean one service with two unrelated shapes.
 */
@Module({
  providers: [AiModelRegistry, AiUsageService, AiService, OpenRouterService],
  exports: [AiService, OpenRouterService],
})
export class AiModule {}
