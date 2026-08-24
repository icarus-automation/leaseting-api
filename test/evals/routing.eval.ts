/**
 * Measures the router against real model calls.
 *
 * This is not a unit test and it is not in the jest suite, because it costs
 * money, needs network, and is allowed to be flaky in a way a test never is.
 * It exists because the router is the highest-risk component in Kit — it
 * decides both whether a question gets answered and which of the user's
 * records are read — and until this ran, every claim about it was a guess
 * about a prompt nobody had executed.
 *
 * Run it after any change to planPrompt, to the dataset catalog, or to the
 * model behind KIT_MODEL_ROUTER:
 *
 *   bun test/evals/routing.eval.ts
 *   bun test/evals/routing.eval.ts --model deepseek:deepseek-reasoner
 *
 * A case fails on either axis. Getting the scope right and the dataset wrong
 * is still a wrong answer, just a differently wrong one.
 */
import 'dotenv/config';
import { createDeepSeek } from '@ai-sdk/deepseek';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { generateObject } from 'ai';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { unwrapJson } from '../../src/core/ai/ai-json.util';
import { dataPlanSchema, planPrompt } from '../../src/modules/kit/data/data-plan';

// DeepSeek raises a compatibility notice on every structured call; the app
// logs it once at boot, and here it would drown the results.
(globalThis as { AI_SDK_LOG_WARNINGS?: unknown }).AI_SDK_LOG_WARNINGS = false;

interface Case {
  ask: string;
  topic: 'in_scope' | 'off_topic';
  /** A dataset id, null for "needs no records", or "*" when either is defensible. */
  dataset: string | null;
  /** Asserted when present — a request naming a person must carry the name. */
  search?: string;
  /**
   * Asserted when present. This is what decides whether the user gets a
   * spreadsheet or a PDF, so a case that names one is measuring the format
   * standard end to end.
   */
  shape?: 'list' | 'letter' | null;
  /**
   * Filters that must appear, keyed by the dataset that needs them.
   *
   * Two datasets can both be right — "unpaid tenants with their contact
   * numbers" is a defensible read of either unpaid_bills or the tenant
   * directory — while only one of them needs narrowing. Asserting the dataset
   * alone would either fail a correct answer or stop measuring the thing that
   * matters, which is that an arrears list never comes back as a directory of
   * everyone.
   */
  requireParams?: Record<string, Record<string, unknown>>;
}

/** How many run at once. Enough to be quick, gentle enough to avoid a 429. */
const CONCURRENCY = 4;

const specArg = process.argv.indexOf('--model');
const spec = specArg === -1 ? (process.env.KIT_MODEL_ROUTER ?? 'deepseek:deepseek-chat') : process.argv[specArg + 1];

function resolveModel(value: string) {
  const [provider, ...rest] = value.split(':');
  const modelId = rest.join(':');
  if (provider === 'deepseek') {
    const key = process.env.DEEPSEEK_API_KEY;
    if (!key) throw new Error('DEEPSEEK_API_KEY is not set');
    return createDeepSeek({ apiKey: key })(modelId);
  }
  if (provider === 'openrouter') {
    const key = process.env.OPENROUTER_API_KEY;
    if (!key) throw new Error('OPENROUTER_API_KEY is not set');
    return createOpenAICompatible({
      name: 'openrouter',
      baseURL: 'https://openrouter.ai/api/v1',
      apiKey: key,
    })(modelId);
  }
  throw new Error(`Unknown provider "${provider}"`);
}

interface Outcome {
  ask: string;
  expected: Case;
  topic: string;
  dataset: string | null;
  pass: boolean;
  detail: string;
  ms: number;
}

async function runCase(model: ReturnType<typeof resolveModel>, testCase: Case): Promise<Outcome> {
  const startedAt = Date.now();
  const today = new Date().toISOString().slice(0, 10);

  try {
    const { object } = await generateObject({
      model,
      schema: dataPlanSchema,
      system: planPrompt(today),
      messages: [{ role: 'user', content: testCase.ask }],
      maxOutputTokens: 400,
      temperature: 0,
      maxRetries: 2,
      // Must match AiService, or the eval measures a pipeline nobody runs.
      experimental_repairText: ({ text }) => Promise.resolve(unwrapJson(text)),
      abortSignal: AbortSignal.timeout(30_000),
    });

    const dataset = object.dataset ?? null;
    const topicOk = object.topic === testCase.topic;
    // Off-topic cases only assert the refusal; what they would have routed to
    // is irrelevant once nothing is going to be read. "*" marks a request where
    // either reading records or not is a defensible reading.
    const datasetOk =
      testCase.topic === 'off_topic' || testCase.dataset === '*' || dataset === testCase.dataset;

    // A name has to survive routing, or the document it feeds comes out blank.
    const search = typeof object.params?.search === 'string' ? object.params.search : null;
    const searchOk =
      !testCase.search ||
      (search !== null && search.toLowerCase().includes(testCase.search.toLowerCase().split(' ')[0]));

    // Only asserted where the case declares it: most cases are questions, and
    // what a question would have been shaped as is not a thing to be right about.
    const shape = object.shape ?? null;
    const shapeOk = testCase.shape === undefined || shape === testCase.shape;

    const required = dataset ? testCase.requireParams?.[dataset] : undefined;
    const missing = Object.entries(required ?? {}).filter(
      ([key, value]) => object.params?.[key] !== value,
    );

    const problems = [
      topicOk ? '' : `topic ${object.topic}`,
      datasetOk ? '' : `dataset ${dataset ?? 'null'}`,
      searchOk ? '' : `search ${search === null ? 'missing' : `"${search}"`}`,
      shapeOk ? '' : `shape ${shape ?? 'null'}`,
      missing.length === 0 ? '' : `missing ${missing.map(([key]) => key).join(', ')}`,
    ].filter(Boolean);

    return {
      ask: testCase.ask,
      expected: testCase,
      topic: object.topic,
      dataset,
      pass: problems.length === 0,
      detail: problems.join(', '),
      ms: Date.now() - startedAt,
    };
  } catch (error) {
    return {
      ask: testCase.ask,
      expected: testCase,
      topic: 'ERROR',
      dataset: null,
      pass: false,
      detail: error instanceof Error ? error.message.slice(0, 80) : String(error),
      ms: Date.now() - startedAt,
    };
  }
}

async function main(): Promise<void> {
  const cases = JSON.parse(
    readFileSync(join(__dirname, 'routing.cases.json'), 'utf8'),
  ) as Case[];
  const model = resolveModel(spec);

  console.log(`\nRouting eval — ${spec} — ${cases.length} cases\n`);

  const outcomes: Outcome[] = [];
  for (let index = 0; index < cases.length; index += CONCURRENCY) {
    const batch = cases.slice(index, index + CONCURRENCY);
    outcomes.push(...(await Promise.all(batch.map((testCase) => runCase(model, testCase)))));
    process.stdout.write(`  ${outcomes.length}/${cases.length}\r`);
  }

  const failures = outcomes.filter((outcome) => !outcome.pass);
  const scoped = outcomes.filter((outcome) => outcome.topic === outcome.expected.topic).length;
  const latencies = outcomes.map((outcome) => outcome.ms).sort((a, b) => a - b);

  console.log(`  scope    ${scoped}/${outcomes.length}`);
  console.log(`  overall  ${outcomes.length - failures.length}/${outcomes.length}`);
  console.log(`  latency  p50 ${latencies[Math.floor(latencies.length / 2)]}ms · max ${latencies.at(-1)}ms`);

  if (failures.length > 0) {
    console.log('\nFailures:');
    for (const failure of failures) {
      const want = `${failure.expected.topic}/${failure.expected.dataset ?? 'null'}`;
      console.log(`  · "${failure.ask}"\n      want ${want} · got ${failure.detail}`);
    }
  }

  console.log('');
  process.exit(failures.length === 0 ? 0 : 1);
}

void main();
