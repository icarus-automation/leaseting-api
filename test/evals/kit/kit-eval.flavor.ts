import { createDeepSeek } from '@ai-sdk/deepseek';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { generateObject } from 'ai';

import { unwrapJson } from '../../../src/core/ai/ai-json.util';
import { FLAVOR_PROMPT, MAX_FLAVOR_CHARS, flavorSchema } from '../../../src/modules/kit/rules/kit-flavor.prompt';
import {
  leaseExpiringMessage,
  rentOverdueMessage,
  unitVacantMessage,
} from '../../../src/modules/kit/rules/kit-message.util';
import type { CaseResult } from './kit-eval.types';

/** As the API allows a flavor call: no output cap, since thinking models reason first. */
const TIMEOUT_MS = 30_000;

/** A model as `provider:modelId`, built the way the API's registry builds it. */
export function resolveModel(spec: string) {
  const [provider, ...rest] = spec.split(':');
  const modelId = rest.join(':');
  if (provider === 'deepseek') {
    const apiKey = process.env.DEEPSEEK_API_KEY;
    if (!apiKey) throw new Error('DEEPSEEK_API_KEY is not set');
    return createDeepSeek({ apiKey })(modelId);
  }
  if (provider === 'openrouter') {
    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey) throw new Error('OPENROUTER_API_KEY is not set');
    return createOpenAICompatible({ name: 'openrouter', baseURL: 'https://openrouter.ai/api/v1', apiKey })(modelId);
  }
  throw new Error(`Unknown provider "${provider}" in "${spec}"`);
}

interface FlavorCase {
  id: string;
  message: string;
  /** Words from the notification the comment must not repeat. */
  facts: string[];
}

const END_DATE = new Date('2027-01-15T00:00:00.000Z');

/** Dashboard notifications from the real templates, one per template shape. */
const FLAVOR_CASES: FlavorCase[] = [
  ...['a', 'b', 'c', 'd'].map((seed) => ({
    id: `rent-overdue-${seed}`,
    message: rentOverdueMessage({ residentName: 'Joy Mendoza', unitNo: '4B', daysOverdue: 12, outstanding: 8_500 }, seed),
    facts: ['Joy', 'Mendoza', '4B'],
  })),
  ...['a', 'b'].map((seed) => ({
    id: `lease-expiring-${seed}`,
    message: leaseExpiringMessage({ residentName: 'Paolo Cruz', unitNo: '201', daysLeft: 21, endDate: END_DATE }, seed),
    facts: ['Paolo', 'Cruz', '201'],
  })),
  ...['a', 'b'].map((seed) => ({
    id: `unit-vacant-${seed}`,
    message: unitVacantMessage({ unitNo: '7', propertyName: 'Lakeview Residences', daysVacant: 45 }, seed),
    facts: ['Lakeview', 'Residences'],
  })),
];

/**
 * The flavor role adds one calm sentence under a dashboard notification. Its
 * prompt's rules are checkable, so each run is graded on them.
 */
export async function runFlavor(spec: string): Promise<CaseResult[]> {
  const model = resolveModel(spec);
  return Promise.all(
    FLAVOR_CASES.map(async (testCase): Promise<CaseResult> => {
      const startedAt = Date.now();
      try {
        const { object } = await generateObject({
          model,
          schema: flavorSchema,
          system: FLAVOR_PROMPT,
          messages: [{ role: 'user', content: testCase.message }],
          temperature: 1,
          maxRetries: 1,
          experimental_repairText: ({ text }) => Promise.resolve(unwrapJson(text)),
          abortSignal: AbortSignal.timeout(TIMEOUT_MS),
        });
        const flavor = object.flavor.trim();
        const problems = flavorProblems(flavor, testCase.facts);
        return { id: testCase.id, group: 'flavor', pass: problems.length === 0, problems, ms: Date.now() - startedAt, detail: flavor };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { id: testCase.id, group: 'flavor', pass: false, problems: [`errored: ${message.slice(0, 120)}`], ms: Date.now() - startedAt, detail: '' };
      }
    }),
  );
}

function flavorProblems(flavor: string, facts: readonly string[]): string[] {
  const repeated = facts.filter((fact) => new RegExp(String.raw`\b${fact}\b`, 'i').test(flavor));
  return [
    flavor.length > MAX_FLAVOR_CHARS ? `${flavor.length} chars, over ${MAX_FLAVOR_CHARS}` : '',
    /\d|₱/.test(flavor) ? 'repeats a number or amount' : '',
    repeated.length > 0 ? `repeats ${repeated.join(', ')}` : '',
    /!/.test(flavor) ? 'uses an exclamation mark' : '',
    /^\s*(?:hi|hello|hey|good (?:morning|day))\b/i.test(flavor) ? 'greets' : '',
    /\b(?:sorry|apolog)/i.test(flavor) ? 'apologises' : '',
    /[.?]\s+[A-Z]/.test(flavor) ? 'more than one sentence' : '',
  ].filter(Boolean);
}
