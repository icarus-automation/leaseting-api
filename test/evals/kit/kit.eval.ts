/**
 * Kit eval: about 50 common questions to Ask Kit and about 15 Intelligent
 * Search queries, graded against what the app's own screens report, plus the
 * dashboard flavor line. One command boots the built API on a seeded database
 * with the Kit models under test, runs everything and prints the pass rates.
 *
 *   bun test/evals/kit/kit.eval.ts                              current defaults only
 *   bun test/evals/kit/kit.eval.ts --candidate deepseek:deepseek-v4-pro
 *   bun test/evals/kit/kit.eval.ts --candidate router=openrouter:google/gemini-2.5-pro --candidate chat=...
 *
 * With a candidate, each role is compared on the cases it decides, all other
 * roles held at the baseline: the router on chat and files, the chat model on
 * chat, the document model on files, the filter model on Intelligent Search
 * and the flavor model on dashboard lines.
 *
 * Options: --baseline <spec|role=spec> (default: the API's built-in defaults),
 * --database-url (default KIT_EVAL_DATABASE_URL, else DATABASE_URL), --docs-url
 * (default KIT_EVAL_DOCS_URL, else DOCS_BASE_URL), --port (8123; cases that
 * break a dataset on purpose boot a second API on the next port),
 * --suites chat,documents,search,flavor, --only <case ids>, --out <file.json>.
 * --baseline-results <file.json> reuses a baseline from the same build and fixtures.
 * Needs `nest build` first, and DEEPSEEK_API_KEY / OPENROUTER_API_KEY for the
 * providers named.
 */
import 'dotenv/config';
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { CHAT_CASES, SEARCH_CASES } from './kit-eval.cases';
import { runFlavor } from './kit-eval.flavor';
import { EvalClient } from './kit-eval.http';
import { inBatches, runChatCase, runSearchCase } from './kit-eval.run';
import { type RunningApi, startApi } from './kit-eval.server';
import { OWNER, readTruth } from './kit-eval.truth';
import { type CaseResult, type ChatCase, KIT_ROLES, type KitRole, type RoleModels, type Truth } from './kit-eval.types';

(globalThis as { AI_SDK_LOG_WARNINGS?: unknown }).AI_SDK_LOG_WARNINGS = false;

/** The API's built-in defaults (src/core/config/env.config.ts), which production runs on. */
const DEFAULT_MODEL = 'deepseek:deepseek-chat';
const SUITES = ['chat', 'documents', 'search', 'flavor'] as const;
type Suite = (typeof SUITES)[number];
const CHAT_CONCURRENCY = 3;
const SEARCH_CONCURRENCY = 4;

/** Which suites each role decides, so a swap is graded only where it can matter. */
const ROLE_SUITES: Record<KitRole, Suite[]> = {
  router: ['chat', 'documents'],
  chat: ['chat'],
  document: ['documents'],
  filter: ['search'],
  flavor: ['flavor'],
};

interface Options {
  baseline: RoleModels;
  baselineResults?: string;
  candidate: Partial<RoleModels>;
  databaseUrl: string;
  docsUrl: string;
  port: number;
  suites: Suite[];
  only: Set<string> | null;
  out: string;
}

interface RunPlan {
  name: string;
  models: RoleModels;
  suites: Suite[];
}

interface RunResult extends RunPlan {
  results: Record<Suite, CaseResult[]>;
}

function parseOptions(argv: string[]): Options {
  const values = (flag: string): string[] =>
    argv.flatMap((arg, index) => (arg === flag && argv[index + 1] ? [argv[index + 1]] : []));
  const one = (flag: string): string | undefined => values(flag).at(-1);

  const baseline = Object.fromEntries(KIT_ROLES.map((role) => [role, DEFAULT_MODEL])) as RoleModels;
  Object.assign(baseline, roleSpecs(values('--baseline')));
  const suites = (one('--suites')?.split(',') ?? [...SUITES]).filter((suite): suite is Suite =>
    (SUITES as readonly string[]).includes(suite),
  );
  const databaseUrl = one('--database-url') ?? process.env.KIT_EVAL_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('Set --database-url, KIT_EVAL_DATABASE_URL or DATABASE_URL to a seeded database.');

  return {
    baseline,
    baselineResults: one('--baseline-results'),
    candidate: roleSpecs(values('--candidate')),
    databaseUrl,
    docsUrl: one('--docs-url') ?? process.env.KIT_EVAL_DOCS_URL ?? process.env.DOCS_BASE_URL ?? 'https://docs.leaseting.com',
    port: Number(one('--port') ?? 8123),
    suites,
    only: one('--only') ? new Set(one('--only')!.split(',')) : null,
    out: one('--out') ?? join(tmpdir(), `kit-eval-${new Date().toISOString().replace(/[:.]/g, '-')}.json`),
  };
}

/** "spec" sets every role; "role=spec" sets one. */
function roleSpecs(args: string[]): Partial<RoleModels> {
  const specs: Partial<RoleModels> = {};
  for (const arg of args) {
    const [maybeRole, ...rest] = arg.split('=');
    if (rest.length === 0) {
      for (const role of KIT_ROLES) specs[role] = arg;
    } else if ((KIT_ROLES as readonly string[]).includes(maybeRole)) {
      specs[maybeRole as KitRole] = rest.join('=');
    } else {
      throw new Error(`Unknown role "${maybeRole}" in "${arg}". Roles: ${KIT_ROLES.join(', ')}`);
    }
  }
  return specs;
}

/**
 * The baseline, then the router swapped alone (it decides the chat and file
 * cases), then every other role swapped at once: those decide separate suites.
 */
function planRuns(options: Options): RunPlan[] {
  const plans: RunPlan[] = [{ name: 'baseline', models: options.baseline, suites: options.suites }];
  const swapped = KIT_ROLES.filter((role) => options.candidate[role] && options.candidate[role] !== options.baseline[role]);
  const wanted = (roles: KitRole[]): Suite[] =>
    options.suites.filter((suite) => roles.some((role) => ROLE_SUITES[role].includes(suite)));

  if (swapped.includes('router')) {
    plans.push({
      name: 'router swapped',
      models: { ...options.baseline, router: options.candidate.router! },
      suites: wanted(['router']),
    });
  }
  const others = swapped.filter((role) => role !== 'router');
  if (others.length > 0) {
    const models = { ...options.baseline };
    for (const role of others) models[role] = options.candidate[role]!;
    plans.push({ name: `${others.join(', ')} swapped`, models, suites: wanted(others) });
  }
  return plans.filter((plan) => plan.suites.length > 0);
}

async function execute(plan: RunPlan, options: Options): Promise<RunResult> {
  const results = { chat: [], documents: [], search: [], flavor: [] } as Record<Suite, CaseResult[]>;
  const picked = <T extends { id: string }>(cases: T[]): T[] =>
    options.only ? cases.filter((testCase) => options.only!.has(testCase.id)) : cases;

  console.log(`\n▶ ${plan.name}: ${KIT_ROLES.map((role) => `${role}=${plan.models[role]}`).join('  ')}`);
  if (plan.suites.includes('flavor')) results.flavor = await runFlavor(plan.models.flavor);
  if (!plan.suites.some((suite) => suite !== 'flavor')) return { ...plan, results };

  const logFile = join(tmpdir(), `kit-eval-api-${options.port}.log`);
  let api: RunningApi | null = null;
  try {
    api = await startApi({ port: options.port, databaseUrl: options.databaseUrl, docsBaseUrl: options.docsUrl, models: plan.models, logFile });
    const owner = await EvalClient.signIn(api.baseUrl, OWNER.email, OWNER.password);
    const truth = await readTruth(owner);
    console.log(`  truth: collected today ₱${truth.collectedToday}, ${truth.paidExitsToday} paid exits, ${truth.inParkCount} in the park, debtor ${truth.debtor.name}, switched plate ${truth.override.plate}`);
    console.log(`  truth: unit ${truth.unitTenant.unitNo} rented by ${truth.unitTenant.tenant}, unit ${truth.pastLease.unitNo} once rented by ${truth.pastLease.tenants.join(' / ')}${truth.pastLease.terminated ? ' (terminated)' : ''}, ${truth.propertyDebtors.tenants.length} owe at ${truth.propertyDebtors.propertyName}`);

    const chatCases = picked(CHAT_CASES);
    if (plan.suites.includes('chat')) {
      results.chat = await inBatches(
        chatCases.filter((c) => c.group !== 'documents' && !c.failDatasets),
        CHAT_CONCURRENCY,
        (c) => runChatCase(owner, c, truth),
      );
    }
    if (plan.suites.includes('documents')) {
      results.documents = await inBatches(chatCases.filter((c) => c.group === 'documents'), CHAT_CONCURRENCY, (c) => runChatCase(owner, c, truth));
    }
    if (plan.suites.includes('search')) {
      results.search = await inBatches(picked(SEARCH_CASES), SEARCH_CONCURRENCY, (c) => runSearchCase(owner, c));
    }
    api.stop();
    api = null;

    const failing = plan.suites.includes('chat') ? chatCases.filter((c) => c.failDatasets) : [];
    if (failing.length > 0) results.chat.push(...(await runFailingCases(failing, plan, options, truth)));
  } finally {
    api?.stop();
  }
  return { ...plan, results };
}

/**
 * Cases that break datasets on purpose run on their own API, on the next port,
 * so no other case ever sees a failure it did not ask for.
 */
async function runFailingCases(cases: ChatCase[], plan: RunPlan, options: Options, truth: Truth): Promise<CaseResult[]> {
  const failDatasets = [...new Set(cases.flatMap((c) => c.failDatasets ?? []))];
  const port = options.port + 1;
  console.log(`  failing on purpose: ${failDatasets.join(', ')} (port ${port})`);
  const api = await startApi({
    port,
    databaseUrl: options.databaseUrl,
    docsBaseUrl: options.docsUrl,
    models: plan.models,
    logFile: join(tmpdir(), `kit-eval-api-${port}.log`),
    failDatasets,
  });
  try {
    const owner = await EvalClient.signIn(api.baseUrl, OWNER.email, OWNER.password);
    return await inBatches(cases, CHAT_CONCURRENCY, (c) => runChatCase(owner, c, truth));
  } finally {
    api.stop();
  }
}

function rate(results: readonly CaseResult[]): string {
  if (results.length === 0) return '—';
  const passed = results.filter((result) => result.pass).length;
  return `${passed}/${results.length} (${Math.round((passed / results.length) * 100)}%)`;
}

function percentile(results: readonly CaseResult[], p: number): string {
  const times = results.map((result) => result.ms).filter((ms) => ms > 0).sort((a, b) => a - b);
  if (times.length === 0) return '—';
  return `${(times[Math.min(times.length - 1, Math.floor((p / 100) * times.length))] / 1000).toFixed(1)}s`;
}

function report(runs: RunResult[], options: Options): void {
  for (const run of runs) {
    console.log(`\n■ ${run.name}`);
    for (const suite of run.suites) {
      const results = run.results[suite];
      console.log(`  ${suite.padEnd(10)} ${rate(results).padEnd(13)} p50 ${percentile(results, 50).padEnd(6)} p90 ${percentile(results, 90)}`);
    }
    const groups = [...new Set(run.results.chat.map((result) => result.group))];
    for (const group of groups) {
      console.log(`    ${group.padEnd(12)} ${rate(run.results.chat.filter((result) => result.group === group))}`);
    }
    for (const failure of run.suites.flatMap((suite) => run.results[suite]).filter((result) => !result.pass)) {
      console.log(`  ✗ ${failure.id}: ${failure.problems.join('; ')}\n      ${failure.detail}`);
    }
  }

  const [baseline, ...swaps] = runs;
  if (swaps.length > 0) {
    console.log('\n■ per role: baseline → candidate (pass rate, p50, p90)');
    for (const role of KIT_ROLES) {
      const swap = swaps.find((run) => run.models[role] !== baseline.models[role]);
      if (!swap) continue;
      const suites = ROLE_SUITES[role].filter((suite) => swap.suites.includes(suite));
      const before = suites.flatMap((suite) => baseline.results[suite]);
      const after = suites.flatMap((suite) => swap.results[suite]);
      console.log(
        `  ${role.padEnd(9)} ${baseline.models[role]} ${rate(before)} ${percentile(before, 50)} ${percentile(before, 90)}  →  ${swap.models[role]} ${rate(after)} ${percentile(after, 50)} ${percentile(after, 90)}`,
      );
    }
  }

  writeFileSync(options.out, JSON.stringify(runs, null, 2));
  console.log(`\nFull results: ${options.out}`);
}

async function main(): Promise<void> {
  const options = parseOptions(process.argv.slice(2));
  const [baselinePlan, ...swaps] = planRuns(options);
  if (!baselinePlan) throw new Error('Select at least one eval suite.');
  const baseline = options.baselineResults
    ? loadBaseline(options.baselineResults, baselinePlan, options.only)
    : await execute(baselinePlan, options);
  const runs = [baseline];
  for (const plan of swaps) runs.push(await execute(plan, options));
  report(runs, options);
}

function loadBaseline(file: string, plan: RunPlan, only: Set<string> | null): RunResult {
  const [baseline] = JSON.parse(readFileSync(file, 'utf8')) as RunResult[];
  if (baseline?.name !== 'baseline' || KIT_ROLES.some((role) => baseline.models[role] !== plan.models[role])) {
    throw new Error('The saved baseline does not match the requested baseline models.');
  }
  const expectedIds: Partial<Record<Suite, string[]>> = {
    // Cases that break a dataset on purpose run last, on their own API.
    chat: [
      ...CHAT_CASES.filter((testCase) => testCase.group !== 'documents' && !testCase.failDatasets),
      ...CHAT_CASES.filter((testCase) => testCase.failDatasets),
    ].map((testCase) => testCase.id),
    documents: CHAT_CASES.filter((testCase) => testCase.group === 'documents').map((testCase) => testCase.id),
    search: SEARCH_CASES.map((testCase) => testCase.id),
  };
  for (const suite of plan.suites) {
    const ids = expectedIds[suite]?.filter((id) => !only || only.has(id));
    const actualIds = baseline.results[suite].map((result) => result.id);
    if (!baseline.suites.includes(suite) || (ids && ids.join(',') !== actualIds.join(','))) {
      throw new Error(`The saved baseline does not cover the requested ${suite} cases.`);
    }
  }
  return { ...baseline, suites: plan.suites };
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
