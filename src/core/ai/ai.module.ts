import { Module } from '@nestjs/common';

import { AiModelRegistry } from './ai-model.registry';
import { AiService } from './ai.service';
import { AiUsageService } from './ai-usage.service';
import { OpenRouterService } from './openrouter.service';

@Module({
  providers: [AiModelRegistry, AiUsageService, AiService, OpenRouterService],
  exports: [AiService, OpenRouterService],
})
export class AiModule {}
