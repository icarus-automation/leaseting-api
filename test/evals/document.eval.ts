/**
 * Measures /document quality against real model calls.
 *
 * Not in the jest suite, for the same reasons as routing.eval.ts: it costs
 * money and is allowed to be flaky. Run after any change to the document
 * prompt or to KIT_MODEL_DOCUMENT:
 *
 *   bun test/evals/document.eval.ts
 *   bun test/evals/document.eval.ts --model openrouter:anthropic/claude-haiku-4.5
 *
 * The checks are deliberately mechanical. "Is this a good document" is not
 * something a script can judge, but the four failures that actually shipped
 * are all structural and all detectable:
 *
 *  - retyping rows into a literal table instead of placing a dataset block,
 *    which puts a language model back in the path of a peso figure;
 *  - filling a document with em-dashes when real records were supplied — the
 *    blank notice addressed to a named tenant;
 *  - reaching for a blank fill-in form when a lookup returned nothing, rather
 *    than reporting that nothing matched;
 *  - ignoring the format the user asked for.
 */
import 'dotenv/config';
import { createDeepSeek } from '@ai-sdk/deepseek';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { generateObject } from 'ai';

import {
  DOCUMENT_SYSTEM_PROMPT,
  datasetDirective,
  emptyDatasetDirective,
  formatDirective,
} from '../../src/modules/kit/documents/document-prompt.const';
import {
  documentSpecSchema,
  normalizeSpec,
  type DocumentSpec,
} from '../../src/modules/kit/documents/document-spec';
import { unwrapJson } from '../../src/core/ai/ai-json.util';
import { unpaidBillsDataset } from '../../src/modules/kit/data/unpaid-bills.dataset';
import type { DatasetResult, DatasetRow } from '../../src/modules/kit/data/dataset.types';

(globalThis as { AI_SDK_LOG_WARNINGS?: unknown }).AI_SDK_LOG_WARNINGS = false;

const CONCURRENCY = 3;

/** Anything that renders as "there is nothing here". */
const PLACEHOLDER = /^(|—|–|-{1,3}|n\/?a|tbd|to be filled|_+|\[.*\]|\{.*\}|x{2,}|\.{2,})$/i;

type Fixture = 'many' | 'one' | 'empty' | 'none';

interface DocCase {
  ask: string;
  fixture: Fixture;
  /** Set when the request named a format outright. */
  explicitFormat?: 'PDF' | 'XLSX';
  expect: {
    format?: 'PDF' | 'XLSX';
    /** Whether the spec must place (true) or must omit (false) a dataset block. */
    datasetBlock?: boolean;
    /** Literal table rows the model typed itself. */
    maxTypedRows?: number;
    /** Empty-looking cells. A blank form is allowed them; a real document is not. */
    maxPlaceholders?: number;
  };
}

const CASES: DocCase[] = [
  {
    ask: 'a list of unpaid tenants with their contact numbers',
    fixture: 'many',
    explicitFormat: 'XLSX',
    expect: { format: 'XLSX', datasetBlock: true, maxTypedRows: 0, maxPlaceholders: 0 },
  },
  {
    ask: 'a list of unpaid tenants with their contact numbers',
    fixture: 'many',
    explicitFormat: 'PDF',
    expect: { format: 'PDF', datasetBlock: true, maxTypedRows: 0, maxPlaceholders: 0 },
  },
  {
    ask: 'an overdue accounts report I can show the owner',
    fixture: 'many',
    expect: { datasetBlock: true, maxTypedRows: 0, maxPlaceholders: 0 },
  },
  // The blank-notice regression: one real row, and the document must use it.
  {
    ask: 'for Maria Santos create a PDF notice that I can send to her, with her balance included',
    fixture: 'one',
    expect: { format: 'PDF', maxPlaceholders: 1 },
  },
  {
    ask: 'a demand letter for Maria Santos',
    fixture: 'one',
    expect: { format: 'PDF', maxPlaceholders: 1 },
  },
  // Looked, found nothing: report it, do not hand back an empty grid to fill.
  {
    ask: 'a list of unpaid tenants',
    fixture: 'empty',
    expect: { datasetBlock: false, maxTypedRows: 0, maxPlaceholders: 2 },
  },
  // A blank form is the one case where placeholders are the point.
  {
    ask: 'a blank move-in inspection checklist I can print',
    fixture: 'none',
    expect: { format: 'PDF', datasetBlock: false },
  },
  {
    ask: 'a late rent notice for unit 4B, tenant Juan Dela Cruz, two months overdue',
    fixture: 'none',
    expect: { format: 'PDF', datasetBlock: false },
  },
];

function rows(count: number): DatasetRow[] {
  return Array.from({ length: count }, (_, index) => ({
    tenantName: index === 0 ? 'Maria Santos' : `Tenant ${index + 1}`,
    contactNo: `0918234${String(5678 + index)}`,
    propertyName: 'Mabini Court Apartments',
    unitNo: `10${index % 6}`,
    billType: 'Rent',
    dueDate: new Date(Date.UTC(2026, 6, 5)),
    daysOverdue: 42 - index,
    amount: 8500 + index * 25,
    paid: 0,
    balance: 8500 + index * 25,
    notes: null,
  }));
}

const FIXTURES: Record<Fixture, DatasetResult | null> = {
  many: { dataset: unpaidBillsDataset, rows: rows(40), truncated: false },
  one: { dataset: unpaidBillsDataset, rows: rows(1), truncated: false },
  empty: { dataset: unpaidBillsDataset, rows: [], truncated: false },
  none: null,
};

function systemFor(testCase: DocCase): string {
  const base =
    DOCUMENT_SYSTEM_PROMPT + (testCase.explicitFormat ? formatDirective(testCase.explicitFormat) : '');
  const fixture = FIXTURES[testCase.fixture];
  if (!fixture) return base;
  return (
    base +
    (fixture.rows.length > 0
      ? datasetDirective(fixture)
      : emptyDatasetDirective(fixture.dataset.title))
  );
}

function inspect(spec: DocumentSpec) {
  const datasetBlocks = spec.blocks.filter((block) => block.type === 'dataset');
  const tables = spec.blocks.filter((block) => block.type === 'table');
  const typedRows = tables.flatMap((block) => block.rows);

  const cells = [
    ...typedRows.flat(),
    ...spec.blocks.flatMap((block) => (block.type === 'fields' ? block.items.map((i) => i.value) : [])),
  ];
  const placeholders = cells.filter((cell) => PLACEHOLDER.test(cell.trim())).length;

  return { datasetBlocks: datasetBlocks.length, typedRows: typedRows.length, placeholders };
}

function check(testCase: DocCase, spec: DocumentSpec): string[] {
  const found = inspect(spec);
  const want = testCase.expect;
  const problems: string[] = [];

  if (want.format && spec.format !== want.format) {
    problems.push(`format ${spec.format}, want ${want.format}`);
  }
  if (want.datasetBlock === true && found.datasetBlocks === 0) problems.push('no dataset block');
  if (want.datasetBlock === false && found.datasetBlocks > 0) problems.push('unwanted dataset block');
  if (want.maxTypedRows !== undefined && found.typedRows > want.maxTypedRows) {
    problems.push(`${found.typedRows} typed rows`);
  }
  if (want.maxPlaceholders !== undefined && found.placeholders > want.maxPlaceholders) {
    problems.push(`${found.placeholders} blank cells`);
  }
  return problems;
}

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

const specArg = process.argv.indexOf('--model');
const spec =
  specArg === -1 ? (process.env.KIT_MODEL_DOCUMENT ?? 'deepseek:deepseek-chat') : process.argv[specArg + 1];

async function runCase(model: ReturnType<typeof resolveModel>, testCase: DocCase) {
  const startedAt = Date.now();
  try {
    const { object, usage } = await generateObject({
      model,
      schema: documentSpecSchema,
      system: systemFor(testCase),
      messages: [{ role: 'user', content: testCase.ask }],
      maxOutputTokens: 8_000,
      maxRetries: 2,
      // Must match AiService, or the eval measures a pipeline nobody runs.
      experimental_repairText: ({ text }) => Promise.resolve(unwrapJson(text)),
      abortSignal: AbortSignal.timeout(120_000),
    });
    const problems = check(testCase, normalizeSpec(object));
    return {
      testCase,
      problems,
      ms: Date.now() - startedAt,
      tokens: usage.outputTokens ?? 0,
    };
  } catch (error) {
    return {
      testCase,
      problems: [error instanceof Error ? error.message.slice(0, 70) : String(error)],
      ms: Date.now() - startedAt,
      tokens: 0,
    };
  }
}

async function main(): Promise<void> {
  const model = resolveModel(spec);
  console.log(`\nDocument eval — ${spec} — ${CASES.length} cases\n`);

  const outcomes: Awaited<ReturnType<typeof runCase>>[] = [];
  for (let index = 0; index < CASES.length; index += CONCURRENCY) {
    const batch = CASES.slice(index, index + CONCURRENCY);
    outcomes.push(...(await Promise.all(batch.map((testCase) => runCase(model, testCase)))));
    process.stdout.write(`  ${outcomes.length}/${CASES.length}\r`);
  }

  const failures = outcomes.filter((outcome) => outcome.problems.length > 0);
  const latencies = outcomes.map((outcome) => outcome.ms).sort((a, b) => a - b);
  const tokens = outcomes.reduce((sum, outcome) => sum + outcome.tokens, 0);

  console.log(`  passed   ${outcomes.length - failures.length}/${outcomes.length}`);
  console.log(`  latency  p50 ${latencies[Math.floor(latencies.length / 2)]}ms · max ${latencies.at(-1)}ms`);
  console.log(`  output   ${tokens} tokens total`);

  if (failures.length > 0) {
    console.log('\nFailures:');
    for (const failure of failures) {
      console.log(`  · [${failure.testCase.fixture}] "${failure.testCase.ask.slice(0, 62)}"`);
      console.log(`      ${failure.problems.join(' · ')}`);
    }
  }

  console.log('');
  process.exit(failures.length === 0 ? 0 : 1);
}

void main();
