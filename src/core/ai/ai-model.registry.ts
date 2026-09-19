import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { createDeepSeek } from '@ai-sdk/deepseek';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModel } from 'ai';

import { env } from '../config/env.config';
import { AI_ROLES, AiRole } from './ai.types';

const SPEC_PATTERN = /^([a-z][a-z0-9-]*):(.+)$/;

const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';

const ROLE_ENV: Readonly<Record<AiRole, string>> = {
  router: env.KIT_MODEL_ROUTER,
  chat: env.KIT_MODEL_CHAT,
  document: env.KIT_MODEL_DOCUMENT,
  flavor: env.KIT_MODEL_FLAVOR,
  filter: env.KIT_MODEL_FILTER,
};

export interface ResolvedModel {
  model: LanguageModel;
  provider: string;
  modelId: string;
}

@Injectable()
export class AiModelRegistry implements OnModuleInit {
  private readonly logger = new Logger(AiModelRegistry.name);

  private readonly deepseek = env.DEEPSEEK_API_KEY
    ? createDeepSeek({ apiKey: env.DEEPSEEK_API_KEY })
    : null;

  private readonly openrouter = env.OPENROUTER_API_KEY
    ? createOpenAICompatible({
        name: 'openrouter',
        baseURL: OPENROUTER_BASE_URL,
        apiKey: env.OPENROUTER_API_KEY,
        headers: { 'HTTP-Referer': env.APP_URL, 'X-Title': 'Leaseting' },
      })
    : null;

  onModuleInit(): void {
    this.installWarningLogger();

    for (const role of AI_ROLES) {
      const spec = ROLE_ENV[role];
      if (!SPEC_PATTERN.test(spec)) {
        throw new Error(
          `Invalid model spec for ${role}: "${spec}". Expected "provider:modelId", ` +
            'for example "deepseek:deepseek-chat" or "openrouter:anthropic/claude-haiku-4.5".',
        );
      }
      const { provider } = parse(spec);
      if (provider !== 'deepseek' && provider !== 'openrouter') {
        throw new Error(`Unknown AI provider "${provider}" for ${role}. Use deepseek or openrouter.`);
      }
      if (!this.isConfigured(role)) {
        this.logger.warn(
          `${role} is set to ${spec} but ${provider.toUpperCase()}_API_KEY is unset — that feature is off.`,
        );
      }
    }
  }

  isConfigured(role: AiRole): boolean {
    const { provider } = parse(ROLE_ENV[role]);
    return Boolean(provider === 'deepseek' ? this.deepseek : this.openrouter);
  }

  resolve(role: AiRole): ResolvedModel {
    const { provider, modelId } = parse(ROLE_ENV[role]);

    if (provider === 'deepseek') {
      if (!this.deepseek) throw new Error('DEEPSEEK_API_KEY is not set');
      return { model: this.deepseek(modelId), provider, modelId };
    }
    if (!this.openrouter) throw new Error('OPENROUTER_API_KEY is not set');
    return { model: this.openrouter(modelId), provider, modelId };
  }

  private installWarningLogger(): void {
    const seen = new Set<string>();

    (globalThis as { AI_SDK_LOG_WARNINGS?: unknown }).AI_SDK_LOG_WARNINGS = (options: {
      provider?: string;
      model?: string;
      warnings?: SdkWarning[];
    }) => {
      for (const warning of options.warnings ?? []) {
        const subject = warning.feature ?? warning.setting ?? warning.tool ?? '';
        const key = `${options.provider ?? '?'}/${options.model ?? '?'}/${warning.type}/${subject}`;
        if (seen.has(key)) continue;
        seen.add(key);

        const detail = warning.details ?? warning.message ?? '';
        this.logger.log(
          `${options.model ?? 'model'}: ${warning.type}${subject ? ` (${subject})` : ''}` +
            `${detail ? ` — ${detail}` : ''}`,
        );
      }
    };
  }
}

interface SdkWarning {
  type: string;
  feature?: string;
  setting?: string;
  tool?: string;
  details?: string;
  message?: string;
}

function parse(spec: string): { provider: string; modelId: string } {
  const match = SPEC_PATTERN.exec(spec);
  if (!match) return { provider: 'deepseek', modelId: spec };
  return { provider: match[1], modelId: match[2] };
}
